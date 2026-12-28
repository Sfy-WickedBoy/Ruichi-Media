// undefined = nothing queued, null = reload all. A full refresh always wins.
export function mergeRefresh(previous, change) {
  if (previous === undefined) return change
  if (!previous || !change || previous.to !== change.from) return null
  const ids = [...new Set([...previous.ids, ...change.ids])]
  return ids.length > 128 ? null : { from: previous.from, to: change.to, ids }
}

// Leading + trailing refresh. Continuous collaboration must neither starve
// the UI nor start another batch of project reads on every socket tick.
export function createRefreshQueue(run, { blocked = () => false, interval = 2200 } = {}) {
  let pending, timer
  let next = 0
  function flush() {
    clearTimeout(timer)
    if (pending === undefined) return
    const delay = next - Date.now()
    if (globalThis.document?.hidden) return
    if (blocked() || delay > 0) {
      timer = setTimeout(flush, Math.max(500, delay))
      return
    }
    const change = pending
    pending = undefined
    next = Date.now() + interval
    run(change)
  }
  return {
    push(change = null) {
      pending = mergeRefresh(pending, change)
      flush()
    },
    flush,
    reset() {
      clearTimeout(timer)
      pending = undefined
      next = 0
    },
  }
}
