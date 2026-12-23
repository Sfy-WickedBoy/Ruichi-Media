const statusLabels = {
  pending: '排队中',
  processing: '生成中',
  sd2_waiting: '素材准备中',
  upscale_pending: '等待画质增强',
  upscaling: '画质增强中',
  interpolation_pending: '等待补帧',
  interpolating: '画面补帧中',
  persisting: '保存成片',
  billing_reconciliation: '等待结算',
  completed: '已完成',
  failed: '生成失败',
  retryable: '可重试',
}

export function toolMediaStatusText(status) {
  return statusLabels[status] || status || '草稿'
}

export function toolMediaDisplayId(item) {
  return item?.video_generation_id || item?.id || ''
}

export function toolMediaHistoryKey(item, media) {
  return item ? `${item.history_kind || media}:${item.id}` : ''
}

export async function loadToolImages(api, dramaId, trackedId) {
  const project = Number(dramaId)
  const query = { page_size: 30, tool_only: 1 }
  if (project > 0) query.drama_id = project
  const out = await api.list(query)
  const rows = (out.items || out || []).slice(0, query.page_size)
  // A long-running edit can fall off the first page while this tab is open.
  if (trackedId && rows.length === query.page_size && !rows.some(row => row.id === trackedId)) {
    const tracked = await api.get(trackedId)
    if (tracked?.id === trackedId && (!project || Number(tracked.drama_id) === project)) {
      rows.pop()
      rows.push(tracked)
    }
  }
  return rows
}

export function chooseToolMediaFeatured(items, options = {}) {
  const list = Array.isArray(items) ? items : []
  const keyOf = options.keyOf || (() => '')
  const activeStatuses = options.activeStatuses || new Set()
  const current = options.current || null
  const preferred = options.preferred || null
  const selectedKey = keyOf(preferred || current)
  const selectedHistory = list.find((item) => keyOf(item) === selectedKey)
  if (selectedHistory) return selectedHistory
  if (preferred) return preferred

  const currentTabPending = activeStatuses.has(current?.status) && keyOf(current) === options.currentSubmissionKey
    ? current
    : null
  return currentTabPending || list.find((item) => !activeStatuses.has(item.status)) || null
}
