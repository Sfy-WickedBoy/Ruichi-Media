import request from '@/utils/request'
import { readSessionToken } from '@/utils/authUser'
import { projectSession, hasPendingProjectText } from '@/composables/useProjectCollaboration'
import { sharePendingRead } from './sharePendingRead'

const pendingStyleFills = new Map()

export const dramaAPI = {
  importResource(id, data) {
    return request.post(`/dramas/${id}/resources/import`, data)
  },
  list(params, options) {
    return request.get('/dramas', { timeout: 15000, ...options, params: params || {} })
  },
  create(data) {
    return request.post('/dramas', data)
  },
  get(id, options) {
    return request.get(`/dramas/${id}`, options)
  },
  getStoryboardSummaryProject: sharePendingRead(id => request.get(`/dramas/${id}`, {
    timeout: 15000, errorHandledLocally: true, params: { storyboard_view: 'summary' },
  })),
  getStoryboardSummaries: sharePendingRead(episodeId => request.get(`/episodes/${episodeId}/storyboards`, {
    timeout: 15000, params: { view: 'summary', include_video_posters: 1 },
  })),
  getCharacters(id) {
    return request.get(`/dramas/${id}/characters`)
  },
  update(id, data) {
    return request.put(`/dramas/${id}`, data)
  },
  delete(id) {
    return request.delete(`/dramas/${id}`)
  },
  appendEpisodes(id, episodes) {
    return request.put(`/dramas/${id}/episode-edits`, { mode: 'append', episodes }, { errorHandledLocally: true })
  },
  updateEpisode(id, episode, patch) {
    if (projectSession.enabled && projectSession.id === Number(id)) {
      const fields = Object.fromEntries(Object.entries(patch).filter(([field, value]) => value !== undefined && !hasPendingProjectText('episodes', episode.id, field) && value !== episode[field]))
      return request.patch(`/dramas/${id}/collaboration/episodes`, { updates: [{ id: episode.id, fields }] }, { errorHandledLocally: true, projectEpisodeBaseline: episode })
    }
    return request.put(`/dramas/${id}/episode-edits`, {
      mode: 'update', episodes: [{ ...patch, id: episode.id,
        expected_title: episode.title, expected_script_content: episode.script_content }],
    }, { errorHandledLocally: true })
  },
  deleteEpisode(id, episode) {
    return request.put(`/dramas/${id}/episode-edits`, {
      mode: 'delete', episodes: [{ id: episode.id, expected_updated_at: episode.updated_at }],
    }, { errorHandledLocally: true })
  },
  saveCharacters(id, data) {
    return request.put(`/dramas/${id}/characters`, data)
  },
  // Keep legacy style completion off the rendering path. Only an explicit
  // style change on this same project must wait to avoid an out-of-order save.
  backfillStyle(id, metadata) {
    const key = Number(id)
    const current = pendingStyleFills.get(key)
    if (current) return current
    const pending = request.put(`/dramas/${id}/outline`, { metadata }, {
      timeout: 5000, errorHandledLocally: true,
    }).catch(() => {}).finally(() => pendingStyleFills.delete(key))
    pendingStyleFills.set(key, pending)
    return pending
  },
  async saveOutline(id, data) {
    const pending = pendingStyleFills.get(Number(id))
    if (pending && (data?.style !== undefined || data?.metadata?.style_prompt_en !== undefined || data?.metadata?.style_prompt_zh !== undefined)) {
      const token = readSessionToken()
      await pending
      if (token !== readSessionToken()) throw new Error('登录状态已变更，请重新打开项目')
    }
    return request.put(`/dramas/${id}/outline`, data)
  },
  saveProgress(id, data) {
    return request.put(`/dramas/${id}/progress`, data)
  },
  saveCanvasLayout(id, canvasLayout, workflowGroups, config) {
    const body = {}
    if (canvasLayout != null) body.canvas_layout = canvasLayout
    if (workflowGroups !== undefined) body.workflow_groups = workflowGroups
    return request.put(`/dramas/${id}/canvas-layout`, body, config)
  },
  getStoryboards(episodeId, params, options) {
    return request.get(`/episodes/${episodeId}/storyboards`, { ...options, params })
  },
  generateStoryboard(episodeId, options) {
    // 兼容旧调用方式: generateStoryboard(episodeId, model, style)
    let body = {};
    if (arguments.length > 2 || typeof options === 'string') {
       body.model = arguments[1];
       body.style = arguments[2];
    } else {
       body = options || {};
    }
    return request.post(`/episodes/${episodeId}/storyboards`, body)
  },
  finalizeEpisode(episodeId, data) {
    return request.post(`/episodes/${episodeId}/finalize`, data || {})
  },
  extractBackgrounds(episodeId, body) {
    return request.post(`/images/episode/${episodeId}/backgrounds/extract`, body || {})
  },
  exportDrama(id) {
    return request.get(`/dramas/${id}/export`, { responseType: 'blob' })
  },
  importDrama(file) {
    const form = new FormData()
    form.append('file', file)
    return request.post('/dramas/import', form, { headers: { 'Content-Type': 'multipart/form-data' } })
  },
  listExamples() {
    return request.get('/dramas/examples')
  },
  importExample(filename) {
    return request.post('/dramas/import-example', { filename })
  }
}
