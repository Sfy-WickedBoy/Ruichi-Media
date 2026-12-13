// Media tags cannot send X-LMD-Session. On older sessions the first requests
// may race the HttpOnly cookie refresh. Retry only those local resources, once.
export async function restoreMediaSession(request, readToken, doc = document) {
  const token = readToken()
  if (!token) return
  const failed = new Map()
  function remember(event) {
    const el = event.target
    if (!['IMG', 'VIDEO', 'AUDIO'].includes(el?.tagName) || !el.src) return
    let url
    try { url = new URL(el.src, doc.baseURI) } catch { return }
    if (url.origin !== doc.location.origin || !url.pathname.startsWith('/static/')) return
    // Several views hide or unmount a thumbnail on its first error. Let them
    // receive that event only if the refresh or the single retry also fails.
    event.stopImmediatePropagation()
    failed.set(el, el.src)
  }
  let restored = false
  doc.addEventListener('error', remember, true)
  try {
    await request.post('/auth/session-cookie', {}, { timeout: 6000, errorHandledLocally: true })
    restored = true
  } catch {
    // The interceptor handles authentication failures.
  } finally {
    doc.removeEventListener('error', remember, true)
  }
  if (readToken() !== token) return
  for (const [el, src] of failed) {
    if (!el.isConnected || el.src !== src) continue
    if (!restored) el.dispatchEvent(new Event('error'))
    else if (el.tagName === 'IMG') el.src = src
    else el.load()
  }
}
