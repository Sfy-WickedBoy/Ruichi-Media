const RETRY_KEY = 'lmd_route_chunk_retry'

export function isRouteChunkError(error) {
  return /failed to fetch dynamically imported module|importing a module script failed|error loading dynamically imported module|unable to preload css/i.test(String(error?.message || ''))
}

export function recoverRouteChunk(targetPath) {
  // The catch-all also handles unknown paths. A hard reload must stay in-app.
  if (typeof targetPath !== 'string' || !targetPath.startsWith('/')) return false
  try {
    if (new URL(targetPath, 'http://localminidrama.invalid').origin !== 'http://localminidrama.invalid') return false
    const previous = JSON.parse(sessionStorage.getItem(RETRY_KEY) || 'null')
    if (previous?.path === targetPath) return false
    sessionStorage.setItem(RETRY_KEY, JSON.stringify({ path: targetPath }))
  } catch {
    return false
  }
  window.location.assign(targetPath)
  return true
}

export function clearRouteChunkRetry() {
  try { sessionStorage.removeItem(RETRY_KEY) } catch { /* Storage may be disabled. */ }
}
