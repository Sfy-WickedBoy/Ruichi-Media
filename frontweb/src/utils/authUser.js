export function readSessionToken() {
  try { return globalThis.localStorage?.getItem('lmd_auth_token') || '' }
  catch { return '' }
}

// The cached display identity is not a credential. Damage must not invalidate
// a valid session token or the HttpOnly cookie.
export function readAuthUser(storage) {
  let raw
  try {
    storage ??= globalThis.localStorage
    raw = storage?.getItem?.('lmd_auth_user')
  } catch { return null }
  if (!raw) return null
  try {
    const value = JSON.parse(raw)
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid cached user')
    return value
  } catch (_) {
    try { storage?.removeItem?.('lmd_auth_user') } catch { /* Storage may be read-only. */ }
    return null
  }
}

export function writeAuthUser(user, storage = globalThis.localStorage) {
  if (!user || typeof user !== 'object' || Array.isArray(user)) {
    storage?.removeItem?.('lmd_auth_user')
    return
  }
  storage?.setItem?.('lmd_auth_user', JSON.stringify(user))
}
