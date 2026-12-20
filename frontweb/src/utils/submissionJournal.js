import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import { createClientRequestId } from './requestId.js'
import { notifyNetwork } from './networkPolicy.js'

const submissions = [
  /^\/(dramas|creative-boards|omni-video-sequences|images|videos|video-merges|omni-video-jobs|relay-generations|las-media-jobs|viral-edit-jobs)$/,
  /^\/(generation\/characters|generation\/story(?:\/append)?|characters\/batch-generate-images|scenes\/generate-image)$/,
  /^\/(omni-video-jobs\/polish-prompt|storyboards\/batch-infer-params|audio\/extract(?:\/batch)?|extract-description-from-image)$/,
  /^\/(characters|scenes|props)\/\d+\/extract-from-image$/,
  /^\/(characters\/\d+\/extract-anchors|storyboards\/\d+\/(?:regenerate-layout-description|split-by-audio))$/,
  /^\/(images|videos)\/episode\/\d+\/batch$/,
  /^\/(images\/scene|videos\/image)\/\d+$/,
  /^\/(characters|scenes)\/\d+\/generate-(image|four-view-image|prompt)$/,
  /^\/props\/\d+\/(generate|generate-prompt)$/,
  /^\/episodes\/\d+\/(storyboards|props\/extract|finalize)$/,
  /^\/images\/episode\/\d+\/backgrounds\/extract$/,
  /^\/storyboards\/\d+\/(frame-prompt|polish-prompt|universal-segment-prompt|upscale|rebuild-video-prompt)$/,
  /^\/(creative-boards\/\d+\/deliveries|omni-video-sequences\/\d+\/shots)$/,
  /^\/(tools\/[\w-]+\/runs|tool-runs\/[\w-]+\/retry)$/,
  /^\/(video-drafts\/[\w-]+\/finalize|video-upscales\/[\w-]+\/submit|omni-video-jobs\/[\w-]+\/retry(-postprocess)?)$/,
]
export function recoverableSubmission(method, path, body) {
  if (method === 'put') return /^\/dramas\/\d+\/episode-edits$/.test(path) && body?.mode === 'append'
  return method === 'post' && submissions.some(pattern => pattern.test(path))
}

export function digestJson(value) {
  const stable = JSON.stringify(value, (_, v) => v && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map(key => [key, v[key]])) : v)
  return bytesToHex(sha256(new TextEncoder().encode(stable)))
}

// Keep only the operation identity and a digest. Never persist credentials,
// prompts, uploaded content or response bodies in this journal.
const prefix = user => 'lmd:submission:v1:' + user + ':'
const fallback = new Map()
function read(key) {
  if (fallback.has(key)) return fallback.get(key)
  try { return JSON.parse(localStorage.getItem(key)) }
  catch { return fallback.get(key) }
}

export function pendingSubmissions(user) {
  if (!user) return []
  const keys = new Set(fallback.keys())
  try {
    for (let i = 0; i < localStorage.length; i++) keys.add(localStorage.key(i))
  } catch { /* In-memory recovery still works. */ }
  return [...keys].filter(key => key?.startsWith(prefix(user))).map(read)
    .filter(entry => entry?.key?.startsWith(prefix(user)) && /^[\w-]{12,96}$/.test(entry.id))
}

export function rememberSubmission(entry) {
  try { localStorage.setItem(entry.key, JSON.stringify(entry)); fallback.delete(entry.key) }
  catch { fallback.set(entry.key, entry) }
  notifyNetwork('submissions-changed')
}

export function forgetSubmission(entry) {
  if (read(entry.key)?.id !== entry.id) return
  fallback.delete(entry.key)
  try { localStorage.removeItem(entry.key) } catch { fallback.set(entry.key, null) }
  notifyNetwork('submissions-changed')
}

export function prepareSubmission(user, config, body) {
  const { idempotency_key: businessKey, ...fields } = body || {}
  // Several wrappers generate a new UUID on each click. When a receipt is
  // missing retain the first UUID, including the collaboration operation ID.
  const generatedKey = typeof businessKey === 'string' && /^[0-9a-f-]{36}$/i.test(businessKey)
  const fingerprint = digestJson([config.method, config.url, generatedKey ? fields : body])
  const key = prefix(user) + fingerprint
  const old = read(key)
  const previous = old?.key === key && /^[\w-]{12,96}$/.test(old.id) ? old : null
  const projectOperation = config.headers['X-Project-Operation']
  const original = config._lmdAuthRecovery && config.headers['X-Client-Operation']
  const entry = previous || {
    id: original || createClientRequestId(), key, route: config.url, created: Date.now(),
    ...(generatedKey ? { businessKey } : {}), ...(projectOperation ? { projectOperation } : {}),
  }
  config.headers['X-Client-Operation'] = entry.id
  if (entry.projectOperation && projectOperation) config.headers['X-Project-Operation'] = entry.projectOperation
  if (entry.businessKey && generatedKey) config.data = JSON.stringify({ ...body, idempotency_key: entry.businessKey })
  return { entry, previous }
}
