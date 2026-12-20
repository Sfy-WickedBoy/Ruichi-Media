import request from '@/utils/request'

export const taskAPI = {
  get(taskId, signal) {
    return request.get(`/tasks/${taskId}`, { signal, networkPoll: true, timeout: 10000, errorHandledLocally: true })
  },
  cancel(taskId, body) {
    return request.post(`/tasks/${taskId}/cancel`, body || {})
  },
  async activeImages(keys) {
    const result = []
    for (let start = 0; start < keys.length; start += 64) {
      const resource_ids = keys.slice(start, start + 64).join(',')
      const rows = await request.get('/tasks', { params: { resource_ids }, errorHandledLocally: true })
      if (Array.isArray(rows)) result.push(...rows)
    }
    return result
  },
  listByResource(resourceId) {
    return request.get('/tasks', { params: { resource_id: String(resourceId) } })
  },
}
