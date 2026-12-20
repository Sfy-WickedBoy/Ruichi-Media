import axios from 'axios'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import { digestJson } from './submissionJournal.js'
import { createClientRequestId } from './requestId.js'
import { readAuthUser, readSessionToken } from './authUser.js'
import { isTransient, offline, retryDelay, waitForNetwork } from './networkPolicy.js'

const sessions = '/media/upload-sessions'
const active = new Map()
const memory = new Map()
export const useResumableUpload = file => file?.size >= 8 * 1024 ** 2 && /\.(mov|mp4|m4v|webm)$/i.test(file.name)

// Hash bounded slices, including on non-HTTPS sites where SubtleCrypto is absent.
// Never persist file bytes, names or credentials in browser storage.
async function checksum(file, check) {
  const hash = sha256.create()
  const size = 2 * 1024 ** 2
  for (let start = 0; start < file.size; start += size) {
    check()
    hash.update(new Uint8Array(await file.slice(start, start + size).arrayBuffer()))
  }
  return bytesToHex(hash.digest())
}

function resumeId(key) {
  let id = memory.get(key)
  try { id ||= localStorage.getItem(key) } catch { /* storage disabled */ }
  if (!/^[\w-]{12,96}$/.test(id || '')) id = createClientRequestId()
  memory.set(key, id)
  try { localStorage.setItem(key, id) } catch { /* Can resume in this tab. */ }
  return id
}

export async function uploadVideoParts(request, file, {
  purpose = 'media', name = file.name, category, drama_id, onUploadProgress, signal,
  wait = waitForNetwork,
} = {}) {
  const token = readSessionToken()
  const user = readAuthUser()?.id
  const check = () => {
    if (signal?.aborted || token !== readSessionToken() || user !== readAuthUser()?.id) throw new axios.CanceledError('上传已取消')
  }
  const progress = (phase, loaded) => onUploadProgress?.({ phase, loaded, total: file.size, progress: loaded / file.size })
  progress('checking', 0)
  const meta = {
    purpose, name: name || file.name, filename: file.name, size: file.size,
    category: category || undefined, drama_id: drama_id || undefined, sha256: await checksum(file, check),
  }
  check()
  const key = 'lmd:upload:v1:' + digestJson([user || digestJson(token), meta])
  const inFlight = token + ':' + key
  if (active.has(inFlight)) return active.get(inFlight)
  const client_id = resumeId(key)
  const options = { signal, errorHandledLocally: true, timeout: 60000 }

  async function reliable(action, offset) {
    for (let i = 0; ; i++) {
      check()
      // Only these endpoints support safe replay of a specific upload or part.
      while (offline()) {
        progress('paused', offset)
        await wait(15000, signal)
        check()
      }
      try {
        const result = await action()
        check()
        return result
      } catch (error) {
        check()
        if (!isTransient(error)) throw error
        const delay = retryDelay(error, i)
        if (i >= 3 || delay > 30000) throw new Error('上传暂时中断。恢复网络后重新选择同一视频，可从已完成的位置继续。', { cause: error })
        progress('paused', offset)
        await wait(delay, signal)
      }
    }
  }

  async function send() {
    const info = await reliable(() => request.post(sessions, { ...meta, client_id }, options), 0)
    const part = info?.part_size
    let offset = info?.received_bytes
    if (!/^[\w-]{12,96}$/.test(info?.id || '') || info.total_bytes !== file.size ||
      !Number.isSafeInteger(part) || part <= 0 || part > 8 * 1024 ** 2 ||
      !Number.isSafeInteger(offset) || offset < 0 || offset > file.size || (offset !== file.size && offset % part)) {
      throw new Error('未能确认视频上传进度，请重新选择原文件')
    }
    const endpoint = sessions + '/' + info.id
    progress(offset ? 'resumed' : 'upload', offset)
    while (offset < file.size) {
      const end = Math.min(offset + part, file.size)
      const chunk = await file.slice(offset, end).arrayBuffer()
      const headers = { 'Content-Type': 'application/octet-stream', 'X-Chunk-SHA256': bytesToHex(sha256(new Uint8Array(chunk))) }
      const result = await reliable(() => request.put(endpoint + '/parts/' + (offset / part), chunk, { ...options, headers }), offset)
      if (result?.id !== info.id || result.received_bytes < end || result.received_bytes > file.size ||
        !Number.isSafeInteger(result.received_bytes) || (result.received_bytes !== file.size && result.received_bytes % part)) {
        throw new Error('未能确认视频分片，请重新选择原文件继续')
      }
      offset = result.received_bytes
      progress('upload', offset)
    }
    progress('completing', file.size)
    const result = await reliable(() => request.post(endpoint + '/complete', {}, { ...options, timeout: 180000 }), file.size)
    if (!(purpose === 'media' ? result?.asset?.id : result?.id)) throw new Error('未能确认视频登记结果，请重新选择同一视频核对')
    memory.delete(key)
    try { if (localStorage.getItem(key) === client_id) localStorage.removeItem(key) } catch { /* Keep same ID if unavailable. */ }
    return result
  }

  const pending = send().finally(() => active.delete(inFlight))
  active.set(inFlight, pending)
  return pending
}
