import { readSessionToken } from './authUser.js'
import { createClientRequestId } from './requestId.js'
import { offline, waitForNetwork } from './networkPolicy.js'

function protectedSource(el, doc) {
  if (!['IMG', 'AUDIO', 'VIDEO'].includes(el?.tagName) || !el.src) return null
  try {
    const url = new URL(el.src, doc.baseURI)
    if (url.origin !== doc.location.origin) return null
    return /^\/(?:static\/|api\/v1\/video-upscales\/[\w-]+\/media\/)/.test(url.pathname) ? url.href : null
  } catch { return null }
}

// A media element cannot report the HTTP status. Probe the same protected path
// without downloading the video, then let the browser issue its own Range request.
export function installMediaRecovery(doc = document, readToken = readSessionToken, {
  probe = globalThis.fetch, wait = waitForNetwork, isOffline = offline,
} = {}) {
  const retried = new WeakMap()
  const playing = new WeakSet()
  const pending = new Map()
  const probes = new Map()
  const play = ({ target }) => playing.add(target)
  const pause = ({ target }) => { if (!target.error) playing.delete(target) }
  function available(src) {
    if (!probes.has(src)) {
      const signal = new AbortController()
      const timer = setTimeout(() => signal.abort(), 5000)
      const promise = probe(src, {
        method: 'HEAD', signal: signal.signal, cache: 'no-store', credentials: 'same-origin',
        redirect: 'error', headers: { 'X-Request-ID': createClientRequestId() },
      }).then(res => res.ok ? true : [408, 502, 503, 504].includes(res.status) ? null : false)
        .catch(() => null).finally(() => { clearTimeout(timer); probes.delete(src) })
      probes.set(src, promise)
    }
    return probes.get(src)
  }
  function error(event) {
    const el = event.target
    const src = protectedSource(el, doc)
    const token = readToken()
    if (!src || !token || !el.isConnected || retried.get(el) === src) return
    if (el.error?.code === 1 || el.error?.code === 3) return
    event.stopImmediatePropagation()
    if (pending.get(el)?.src === src) return
    pending.get(el)?.controller.abort()
    const controller = new AbortController()
    const current = () => !controller.signal.aborted && el.isConnected && protectedSource(el, doc) === src && readToken() === token
    const at = el.currentTime || 0
    const wasPlaying = playing.has(el) || el.paused === false
    pending.set(el, { src, controller })
    async function retry() {
      for (const delay of [500, 2000, 6000, 15000, 30000]) {
        await wait(delay, controller.signal)
        if (!current()) return
        // An offline browser cannot spend a useful retry. Wait for online,
        // periodically checking whether the element or account went away.
        while (isOffline()) {
          await wait(30000, controller.signal)
          if (!current()) return
        }
        const found = await available(src)
        if (!current()) return
        if (found === null) continue
        if (!found) break
        retried.set(el, src)
        if (el.tagName === 'IMG') el.src = src
        else {
          el.addEventListener('loadedmetadata', () => {
            if (!current()) return
            if (at > 0 && at < el.duration) el.currentTime = at
            if (wasPlaying) el.play().catch(() => {})
          }, { once: true })
          el.load()
        }
        return
      }
      if (current()) {
        retried.set(el, src)
        el.dispatchEvent(new Event('error'))
      }
    }
    void retry().catch(() => {}).finally(() => {
      if (pending.get(el)?.controller === controller) pending.delete(el)
    })
  }
  function loaded({ target }) {
    if (retried.has(target)) retried.delete(target)
  }
  const handlers = { error, playing: play, pause, load: loaded, ended: pause, canplay: loaded }
  for (const [name, handler] of Object.entries(handlers)) doc.addEventListener(name, handler, true)
  return () => {
    for (const [name, handler] of Object.entries(handlers)) doc.removeEventListener(name, handler, true)
    for (const { controller } of pending.values()) controller.abort()
    pending.clear()
  }
}
