import { safeRedirectPath } from './routeRecovery.js'

const isId = value => typeof value === 'string' && /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) && Number(value) > 0

// Validate before a lazy view can interpolate URL values into an API path.
function invalidDestination(to) {
  const id = to.params.id
  if (id !== undefined && !(to.name === 'film' && id === 'new') && !isId(id)) return true
  if ((to.name === 'film' || to.name === 'film-canvas') &&
    ['episode', 'episode_id'].some(key => key in to.query && !isId(to.query[key]))) return true
  if (to.name === 'media-library' && 'drama_id' in to.query && !isId(to.query.drama_id)) return true
  if (to.name === 'video-upscale' && 'job' in to.query) {
    const job = to.query.job
    return typeof job !== 'string' || !/^[\w-]+$/.test(job)
  }
  if (to.name !== 'free-create') return false
  const query = to.query
  return ['sequence_id', 'episode_id', 'drama_id', 'replay_generation_id'].some(
    key => key in query && !isId(query[key])
  ) || (query.episode_id != null && !query.drama_id)
}

function decodeSegment(value) {
  try { return decodeURIComponent(value) } catch { return value }
}

export function routeDecision(to, token, user) {
  if (token && user?.must_change_password && to.name !== 'change-password') return '/change-password'
  if (to.name === 'not-found') return true
  // Vue Router matches routes case-insensitively and accepts a trailing slash.
  // Canonicalize only known, ASCII application paths. Preserve search and hash.
  const path = to.path.replace(/\/+$/, '').toLowerCase() || '/'
  if (path !== to.path) return { path, query: to.query, hash: to.hash, replace: true }
  if (invalidDestination(to)) return {
    name: 'not-found', params: { pathMatch: to.path.slice(1).split('/').map(decodeSegment) }, query: to.query, hash: to.hash,
  }
  if (!to.meta.public && !token) return { path: '/login', query: { redirect: to.fullPath } }
  if (to.name === 'change-password' && !user?.must_change_password) return '/account'
  if (to.meta.admin && user?.console_access !== true) return '/'
  if (to.name === 'login' && token) return safeRedirectPath(to.query.redirect)
  return true
}

// Remount only when the underlying document or tool changes. Steps, filters
// and hashes belong to the current instance and must not reset local edits.
export function routeViewKey(route) {
  if (route.name === 'media-library') return JSON.stringify([route.path, route.query.drama_id])
  if (route.name !== 'free-create') return route.path
  const { sequence_id, drama_id, episode_id, replay_generation_id, asset_id, assets, media_url, media_type } = route.query
  return JSON.stringify([route.path, sequence_id, drama_id, episode_id, replay_generation_id, asset_id, assets, media_url, media_type])
}

export function requestedEpisode(query) {
  const raw = query.episode ?? query.episode_id
  return isId(raw) ? Number(raw) : null
}

export function resolveEpisode(episodes, id) {
  if (!id || !Array.isArray(episodes)) return null
  // Existing links can use an episode number. Database IDs take precedence.
  return episodes.find(ep => Number(ep.id) === id)
    || episodes.find(ep => Number(ep.episode_number) === id)
    || null
}

export function episodeFromRoute(episodes, query, hash) {
  const id = requestedEpisode(query)
  if (id) return resolveEpisode(episodes, id)
  const shot = storyboardTarget(hash)
  return shot ? episodes?.find(ep => ep.storyboards?.some(item => Number(item.id) === shot)) || null : null
}

export function storyboardTarget(hash) {
  const match = /^#sb-(\d+)$/.exec(hash)
  return match && isId(match[1]) ? Number(match[1]) : null
}

export function routeScroll(to, from, saved) {
  if (saved) return saved
  if (to.hash && typeof document !== 'undefined') {
    const el = document.getElementById(to.hash.slice(1))
    if (el) return { el }
  }
  if (routeViewKey(to) !== routeViewKey(from)) return { left: 0, top: 0 }
  return false
}
