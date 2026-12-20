import axios from 'axios'
import { readAuthUser, readSessionToken } from './authUser.js'
import { createClientRequestId } from './requestId.js'
import { isTransient, notifyNetwork, offline, retryableRead, retryDelay, waitForNetwork } from './networkPolicy.js'
import { digestJson, forgetSubmission, prepareSubmission, recoverableSubmission, rememberSubmission } from './submissionJournal.js'

function json(value) {
  if (typeof value !== 'string') return value
  try { return JSON.parse(value) } catch { return null }
}

function parseResponse(response, config) {
  const payload = json(response.data)
  if (!payload || typeof payload !== 'object') {
    throw new axios.AxiosError('接口响应不完整', 'ERR_INCOMPLETE_JSON', response.config || config)
  }
  return payload
}

// These handlers promise a task ID even when the output is not yet available.
// A proxy can return a well-formed but empty JSON object with a 200 status.
const taskSubmission = /^\/(?:images|videos|generation\/(?:characters|story\/append)|storyboards\/\d+\/frame-prompt|episodes\/\d+\/(?:storyboards|props\/extract|finalize)|images\/episode\/\d+\/backgrounds\/extract|characters\/\d+\/generate-(?:four-view-)?image|scenes\/(?:generate-image|\d+\/generate-four-view-image)|props\/\d+\/generate)$/

function expectsTask(config) {
  return taskSubmission.test(config.url) || (config.url === '/generation/story' && !!json(config.data)?.drama_id)
}

function validAcknowledgement(config, body) {
  if (body?.success === false) return true
  const data = body?.data ?? body
  if (config.url === '/dramas' || config.url === '/creative-boards') return Number.isSafeInteger(data?.id) && data.id > 0
  if (/^\/dramas\/\d+\/episode-edits$/.test(config.url)) return Array.isArray(data?.episodes) && data.episodes.length > 0
  // Board retries return the persisted generation record. A replayed board
  // video can have a generation ID without an Omni job ID.
  if (['/images', '/omni-video-jobs'].includes(config.url) && json(config.data)?.source_context === 'creative_board') {
    return Number(config.url === '/images' ? data?.id : data?.video_generation_id) > 0
  }
  if (/^\/omni-video-jobs(?:\/[\w-]+\/retry)?$/.test(config.url)) return Number(data?.omni_job_id) > 0
  if (!expectsTask(config)) return true
  if (/^\/episodes\/\d+\/finalize$/.test(config.url) && data?.task_id === null && data.scenes_count === 0) return true
  const id = typeof data === 'string' ? data : data?.task_id ?? data?.image_generation?.task_id
  return typeof id === 'string' && /^[\w-]{1,128}$/.test(id)
}

function originalResponse(config, receipt) {
  const response = { data: receipt.body, status: receipt.status_code, config, headers: new axios.AxiosHeaders() }
  if (response.status >= 400) throw new axios.AxiosError('请求失败', 'ERR_BAD_REQUEST', config, null, response)
  return response
}

function unconfirmed(config, entry) {
  const error = new axios.AxiosError('还未确认是否已提交，请先核对任务，勿重复生成', 'SUBMISSION_UNCONFIRMED', config)
  error.operationId = entry.id
  return error
}

export function createNetworkTransport(send, {
  readToken = readSessionToken,
  readUser = () => readAuthUser()?.id,
  wait = waitForNetwork,
  online = () => !offline(),
} = {}) {
  const reads = new Map()
  const writes = new Map()

  async function attempt(config, check, timeout) {
    check()
    const headers = new axios.AxiosHeaders(config.headers)
    headers.set('X-Request-ID', createClientRequestId())
    try {
      const res = await send({ ...config, headers, timeout })
      check()
      return res
    } catch (error) {
      check()
      throw error
    }
  }

  async function read(config, check, retry) {
    const budget = Math.min(config.timeout || 15000, 15000)
    const end = Date.now() + budget
    try {
      const first = await attempt(config, check, retry ? Math.min(8500, Math.round(budget * .65)) : budget)
      parseResponse(first, config)
      return first
    } catch (error) {
      if (!isTransient(error)) throw error
      const delay = retryDelay(error)
      if (retry && online() && Date.now() + delay + 500 < end) {
        await wait(delay, config.signal)
        check()
        const remaining = end - Date.now()
        if (remaining > 0 && online()) {
          const headers = new axios.AxiosHeaders(config.headers)
          headers.set('X-Read-Retry', '1')
          const second = await attempt({ ...config, headers }, check, remaining)
          parseResponse(second, config)
          return second
        }
      }
      throw error
    }
  }

  async function lookup(config, entry, check) {
    const headers = new axios.AxiosHeaders()
    const token = axios.AxiosHeaders.from(config.headers).get('X-LMD-Session')
    if (token) headers.set('X-LMD-Session', token)
    try {
      const response = await attempt({
        baseURL: config.baseURL, url: '/submission-receipts/' + entry.id,
        method: 'get', headers, signal: config.signal, withCredentials: config.withCredentials,
        validateStatus: status => status >= 200 && status < 300,
      }, check, 6000)
      const receipt = json(response.data)?.data
      if (receipt?.operation_id !== entry.id || receipt.route !== entry.route) return null
      if (receipt.state === 'recorded' && !validAcknowledgement(config, receipt.body)) return null
      return receipt
    } catch (error) {
      if (axios.isCancel(error)) throw error
      if (error.response?.status === 404 && json(error.response.data)?.error?.code === 'RECEIPT_NOT_FOUND') return { state: 'missing' }
      return null
    }
  }

  async function submit(config, check, { entry, previous }) {
    if (previous) {
      const receipt = await lookup(config, entry, check)
      if (receipt?.state === 'recorded') {
        forgetSubmission(entry)
        return originalResponse(config, receipt)
      }
      // Only another explicit submission with the same payload may send this
      // key again, after a protocol-aware server reported it has no receipt.
      if (receipt?.state !== 'missing') throw unconfirmed(config, entry)
    }
    rememberSubmission(entry)
    try {
      // Synchronous legacy prompt endpoints retain their normal processing time.
      const timeout = expectsTask(config) ? Math.min(config.timeout || 30000, 30000) : config.timeout
      const result = await attempt(config, check, timeout)
      if (!validAcknowledgement(config, parseResponse(result, config))) {
        throw new axios.AxiosError('提交回执不完整', 'ERR_INCOMPLETE_JSON', result.config)
      }
      forgetSubmission(entry)
      return result
    } catch (error) {
      if (axios.isCancel(error)) {
        rememberSubmission({ ...entry, uncertain: true })
        throw error
      }
      const status = error.response?.status
      const code = json(error.response?.data)?.error?.code
      if (!isTransient(error) && !(status >= 500) && !['SUBMISSION_UNCONFIRMED','OPERATION_PENDING','OPERATION_UNCONFIRMED'].includes(code)) {
        forgetSubmission(entry)
        throw error
      }
      // No automatic POST replay, even when the gateway sent an empty 502.
      rememberSubmission({ ...entry, uncertain: true })
      for (const interval of [300, 1250]) {
        if (!online()) break
        await wait(interval, config.signal)
        const receipt = await lookup(config, entry, check)
        if (receipt?.state === 'recorded') {
          forgetSubmission(entry)
          return originalResponse(config, receipt)
        }
        if (receipt?.state === 'unconfirmed') break
      }
      throw unconfirmed(config, entry)
    }
  }

  return async config => {
    const token = config._lmdSessionToken ?? readToken()
    const user = readUser()
    const check = () => {
      if (config.signal?.aborted || readToken() !== token || readUser() !== user) throw new axios.CanceledError('请求已取消', config)
    }
    const body = config.method === 'get' ? undefined : json(config.data)
    const retry = retryableRead(config)
    const polling = config.method === 'get' && !!config.networkPoll
    try {
      if (retry || polling) {
        if (!online()) throw new axios.AxiosError('网络已断开', 'ERR_NETWORK', config)
        // An aborted view must not cancel another view's request.
        if (config.signal || config.cancelToken) return await read(config, check, retry)
        const key = JSON.stringify([token, user, axios.getUri(config), config.timeout, retry, config._lmdUseCookieOnly])
        if (!reads.has(key)) reads.set(key, read(config, check, retry).finally(() => reads.delete(key)))
        const result = await reads.get(key)
        check()
        return { ...result, config }
      }
      if ((token || user) && recoverableSubmission(config.method, config.url, body) && (body || config.data == null)) {
        check()
        const record = prepareSubmission(user || digestJson(token), config, body)
        const key = token + ':' + record.entry.key
        if (!writes.has(key)) writes.set(key, submit(config, check, record).finally(() => writes.delete(key)))
        const result = await writes.get(key)
        check()
        return { ...result, config }
      }
      // Keep existing timeouts and semantics for uploads, authentication and
      // unclassified routes. Login itself is allowed to change the session.
      const headers = new axios.AxiosHeaders(config.headers)
      headers.set('X-Request-ID', createClientRequestId())
      return await send({ ...config, headers })
    } catch (error) {
      if (isTransient(error)) {
        const trace = error.config?.headers?.get?.('X-Request-ID') || error.response?.headers?.['x-request-id']
        notifyNetwork('network-error', { route: config.url, trace })
        if (polling || retry) error.silentNetworkError = true
      }
      throw error
    }
  }
}

export function installNetworkTransport(client) {
  client.defaults.adapter = createNetworkTransport(axios.getAdapter(client.defaults.adapter))
}
