import axios from 'axios'

const transient = new Set(['ERR_NETWORK', 'ECONNABORTED', 'ETIMEDOUT', 'ECONNRESET', 'ERR_INCOMPLETE_JSON'])
export function isTransient(error) {
  if (axios.isCancel(error) || error?.config?.signal?.aborted) return false
  if (error?.response?.status) return [408, 502, 503, 504].includes(error.response.status)
  return transient.has(error?.code)
}

// Only known read-only routes. In particular GET /omni-video-sequences/default
// can create data. Binary downloads and task polling have their own policies.
const reads = [
  /^\/(dramas|creative-boards|omni-video-sequences|assets|images|videos|video-merges|tool-runs|omni-video-jobs|video-upscales|relay-generations|las-media-jobs|viral-edit-jobs)(\/[\w-]+)?$/,
  /^\/(episodes\/\d+\/(storyboards|generation-settings)|dramas\/\d+\/(characters|props|collaboration\/state)|creative-boards\/\d+\/deliveries|video-generations\/\d+\/history-detail)$/,
  /^\/storyboards\/\d+\/frame-prompts$/,
  /^\/(characters|props|scenes|storyboards)\/\d+$/,
  /^\/(ai-configs|homepage\/default-videos|asset-resource-links|notices\/active|billing\/me|models\/available|video-model-capabilities|upload-limits|tools\/audio-generation\/(config|jobs)|tasks)$/,
]

export function retryableRead(config) {
  return config.method === 'get' && !config.networkPoll && config.url !== '/omni-video-sequences/default'
    && (!config.responseType || config.responseType === 'json') && reads.some(pattern => pattern.test(config.url))
}

export function waitForNetwork(ms, signal, manual = false) {
  return new Promise((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer)
      globalThis.window?.removeEventListener('online', stop)
      if (manual) globalThis.window?.removeEventListener('lmd:query-now', stop)
      signal?.removeEventListener('abort', stop)
      if (signal?.aborted) reject(new axios.CanceledError())
      else resolve()
    }
    const timer = setTimeout(stop, ms)
    globalThis.window?.addEventListener('online', stop, { once: true })
    if (manual) globalThis.window?.addEventListener('lmd:query-now', stop, { once: true })
    signal?.addEventListener('abort', stop, { once: true })
    if (signal?.aborted) stop()
  })
}

export function retryDelay(error, attempt = 0) {
  const header = error?.response?.headers?.['retry-after']
  const minimum = Number.isFinite(Number(header)) ? Number(header) * 1000 : Date.parse(header) - Date.now()
  return Math.max(minimum || 0, Math.min(15000, 500 * 2 ** attempt) + Math.random() * 350)
}

export const offline = () => globalThis.navigator?.onLine === false
export function notifyNetwork(name, detail) {
  if (globalThis.window?.dispatchEvent) window.dispatchEvent(new CustomEvent('lmd:' + name, { detail }))
}
