// Share concurrent reads within one session. The next read after completion goes to the server.
export function sharePendingRead(read) {
  const pending = new Map()
  return (id) => {
    let key
    try {
      key = JSON.stringify([localStorage.getItem('lmd_auth_token'), localStorage.getItem('lmd_auth_user'), String(id)])
    } catch {
      // A cookie-only session can still read even if browser storage is blocked.
      return read(id)
    }
    if (!pending.has(key)) {
      pending.set(key, read(id).finally(() => pending.delete(key)))
    }
    return pending.get(key)
  }
}
