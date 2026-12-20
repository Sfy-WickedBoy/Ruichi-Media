import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import { taskAPI } from '@/api/task'
import { imagesAPI } from '@/api/images'
import { videosAPI } from '@/api/videos'
import { monitorTask, taskResult } from '@/utils/taskMonitor'
import { readSessionToken } from '@/utils/authUser'

/** 资源类型常量 */
export const GEN_RESOURCE = {
  CHAR_IMAGE: 'char_image',
  PROP_IMAGE: 'prop_image',
  SCENE_IMAGE: 'scene_image',
  SB_IMAGE: 'sb_image',
  SB_FIRST_IMAGE: 'sb_first_image',
  SB_LAST_IMAGE: 'sb_last_image',
  SB_FRAME_PROMPT: 'sb_frame_prompt',
  SB_VIDEO: 'sb_video',
  EPISODE_MERGE: 'episode_merge',
  EXTRACT_CHARACTERS: 'extract_characters',
  EXTRACT_PROPS: 'extract_props',
  EXTRACT_SCENES: 'extract_scenes',
  GENERATE_STORYBOARD: 'generate_storyboard',
  GENERATE_STORY: 'generate_story',
}

const LAST_FRAME_TYPES = new Set(['last', 'storyboard_last', 'tail', 'last_frame'])
const FIRST_FRAME_TYPES = new Set(['first', 'storyboard_first', 'head', 'first_frame'])

function taskKey({ dramaId, episodeId, resourceType, resourceId }) {
  return `${dramaId}:${episodeId}:${resourceType}:${resourceId}`
}

let taskVersionSequence = 0
let finishVersionSequence = 0

function isLastFrameType(frameType) {
  if (frameType == null || frameType === '') return false
  return LAST_FRAME_TYPES.has(String(frameType).toLowerCase())
}

function isFirstFrameType(frameType) {
  if (frameType == null || frameType === '') return false
  return FIRST_FRAME_TYPES.has(String(frameType).toLowerCase())
}

function sbImageResourceType(frameType) {
  if (isLastFrameType(frameType)) return GEN_RESOURCE.SB_LAST_IMAGE
  if (isFirstFrameType(frameType)) return GEN_RESOURCE.SB_FIRST_IMAGE
  return GEN_RESOURCE.SB_IMAGE
}

function isActiveTaskStatus(status) {
  return status === 'pending' || status === 'processing' || status === 'running'
}

const USER_CANCEL_TASK_MSG = '用户已取消'

export const useGenerationTaskStore = defineStore('generationTask', () => {
  /** @type {Map<string, object>} */
  const tasks = ref(new Map())
  /** @type {Map<string, Promise>} taskId → poll promise */
  const pollPromises = ref(new Map())
  /** 本会话已处理过的恢复 taskId，避免切集重复注册 */
  const recoveredTaskIds = ref(new Set())
  /** 用户或系统主动停止轮询的 taskId */
  const cancelledPollTaskIds = ref(new Set())

  const runningTasks = computed(() => {
    return [...tasks.value.values()].filter((t) => t.status === 'running')
  })

  function _setTask(key, task) {
    const next = new Map(tasks.value)
    next.set(key, task)
    tasks.value = next
  }

  function _deleteTask(key) {
    const next = new Map(tasks.value)
    next.delete(key)
    tasks.value = next
  }

  function _findKeysByTaskId(taskId) {
    if (!taskId) return []
    return [...tasks.value.entries()]
      .filter(([, t]) => t.taskId === taskId)
      .map(([k]) => k)
  }

  function _finishKeys(keys, status, error) {
    for (const key of keys) {
      const existing = tasks.value.get(key)
      if (!existing) continue
      const taskVersion = existing.taskVersion
      const finishVersion = ++finishVersionSequence
      _setTask(key, {
        ...existing,
        status,
        error: error || '',
        finishedAt: Date.now(),
        finishVersion,
      })
      const delay = status === 'failed' ? 8000 : 3000
      setTimeout(() => {
        const current = tasks.value.get(key)
        if (!current || current.taskVersion !== taskVersion || current.finishVersion !== finishVersion) return
        _deleteTask(key)
      }, delay)
    }
  }

  function markRunning(meta) {
    const key = taskKey(meta)
    if (!key || key.includes('undefined') || key.includes('null')) return key
    _setTask(key, {
      ...meta,
      key,
      status: 'running',
      startedAt: Date.now(),
      taskVersion: ++taskVersionSequence,
      finishVersion: null,
    })
    return key
  }

  function releaseSubmitting(meta) {
    const key = taskKey(meta)
    const current = tasks.value.get(key)
    if (current?.status === 'running' && !current.taskId) _deleteTask(key)
  }

  function markDone(meta) {
    const key = typeof meta === 'string' ? meta : taskKey(meta)
    const existing = tasks.value.get(key)
    const taskId = (typeof meta === 'object' ? meta?.taskId : null) || existing?.taskId
    const keys = taskId ? _findKeysByTaskId(taskId) : [key]
    if (keys.length === 0 && key && !existing?.taskId) keys.push(key)
    _finishKeys(keys, 'completed')
  }

  function markFailed(meta, error) {
    const key = typeof meta === 'string' ? meta : taskKey(meta)
    const existing = tasks.value.get(key)
    const taskId = (typeof meta === 'object' ? meta?.taskId : null) || existing?.taskId
    const keys = taskId ? _findKeysByTaskId(taskId) : [key]
    if (keys.length === 0 && key && !existing?.taskId) keys.push(key)
    _finishKeys(keys, 'failed', error)
  }

  function isRunning(meta) {
    const key = taskKey(meta)
    const t = tasks.value.get(key)
    return t?.status === 'running'
  }

  function getRunningForEpisode(dramaId, episodeId) {
    if (dramaId == null) return []
    return runningTasks.value.filter(
      (t) => Number(t.dramaId) === Number(dramaId)
        && (t.resourceType === GEN_RESOURCE.GENERATE_STORY || (episodeId != null && Number(t.episodeId) === Number(episodeId)))
    )
  }

  function getAllRunningTasks() {
    return runningTasks.value
  }

  /** 停止指定 taskId 的轮询并清除 store 中的 running 状态 */
  function stopPollingTask(taskId, reason) {
    if (!taskId) return
    cancelledPollTaskIds.value.add(taskId)
    controllers.get(taskId)?.abort()
    _finishKeys(_findKeysByTaskId(taskId), 'cancelled', reason || '已停止查询')
  }

  /** 取消任务：通知后端并停止前端轮询 */
  async function cancelTask(meta, options = {}) {
    const reason = options.reason || USER_CANCEL_TASK_MSG
    const taskId = typeof meta === 'string' ? meta : meta?.taskId
    if (taskId) {
      try {
        const result = await taskAPI.cancel(taskId, { reason })
        const terminal = taskResult(result)
        if (terminal && terminal.status !== 'cancelled') {
          controllers.get(taskId)?.abort()
          applyResult(taskId, terminal)
          return
        }
      } catch (e) {
        console.warn('[generationTaskStore] cancel API failed:', e?.message)
        // Do not turn a still-running remote task into a locally fake
        // "cancelled" state.  Callers display the API error and leave polling intact.
        throw e
      }
      stopPollingTask(taskId, reason)
      return
    }
    const key = typeof meta === 'string' ? meta : taskKey(meta)
    markFailed(key, reason)
  }

  /** 清除所有 running 任务（页面级兜底） */
  function clearAllRunningTasks(reason) {
    for (const t of [...runningTasks.value]) {
      if (t.taskId) stopPollingTask(t.taskId, reason)
      else markFailed(t, reason || '已清除')
    }
  }

  const controllers = new Map()
  function detachProject(dramaId) {
    // Closing a view stops its queries, never the accepted server jobs.
    for (const task of runningTasks.value) {
      if (!task.taskId || Number(task.dramaId) !== Number(dramaId)) continue
      controllers.get(task.taskId)?.abort()
      controllers.delete(task.taskId)
      pollPromises.value.delete(task.taskId)
      recoveredTaskIds.value.delete(task.taskId)
      queryState(task.taskId, true)
    }
  }

  let session = readSessionToken()
  function resetSession() {
    const next = readSessionToken()
    if (session === next) return
    session = next
    for (const controller of controllers.values()) controller.abort()
    controllers.clear()
    tasks.value.clear()
    pollPromises.value.clear()
    recoveredTaskIds.value.clear()
    cancelledPollTaskIds.value.clear()
  }

  function queryState(taskId, queryPending, error = '') {
    for (const key of _findKeysByTaskId(taskId)) {
      const t = tasks.value.get(key)
      if (t?.status === 'running' && (!!t.queryPending !== queryPending || t.error !== error)) {
        _setTask(key, { ...t, queryPending, error })
      }
    }
  }

  function applyResult(taskId, result) {
    const keys = _findKeysByTaskId(taskId)
    if (['completed', 'failed', 'cancelled'].includes(result.status)) {
      _finishKeys(keys, result.status, result.error)
    } else {
      queryState(taskId, true, result.error)
      recoveredTaskIds.value.delete(taskId)
    }
  }

  async function reconcileRunningTasks({ dramaId, episodeId } = {}) {
    resetSession()
    const current = session
    const running = dramaId ? getRunningForEpisode(dramaId, episodeId) : runningTasks.value
    for (const t of running) {
      if (current !== readSessionToken()) return
      if (!t.taskId || pollPromises.value.has(t.taskId)) continue
      try {
        const result = taskResult(await taskAPI.get(t.taskId))
        if (result && current === readSessionToken()) applyResult(t.taskId, result)
      } catch { queryState(t.taskId, true) }
    }
  }

  function pollTask(taskId, meta, onDone, options = {}) {
    resetSession()
    if (!taskId) return Promise.resolve({ status: 'timeout', error: '缺少任务编号' })
    if (cancelledPollTaskIds.value.has(taskId)) return Promise.resolve({ status: 'cancelled', error: '任务已取消' })
    const old = tasks.value.get(taskKey(meta))
    if (!old || old.taskId !== taskId || old.status !== 'running') markRunning({ ...meta, taskId })
    if (pollPromises.value.has(taskId)) return pollPromises.value.get(taskId)
    const controller = new AbortController()
    controllers.set(taskId, controller)
    const promise = monitorTask(taskId, taskAPI.get, {
      ...options, signal: controller.signal,
      stopped: () => cancelledPollTaskIds.value.has(taskId),
      onConnection: online => queryState(taskId, !online),
    }).then(async result => {
      if (cancelledPollTaskIds.value.has(taskId)) return { status: 'cancelled', error: '任务已取消' }
      if (controller.signal.aborted || session !== readSessionToken()) return { status: 'stopped' }
      applyResult(taskId, result)
      if (result.status === 'completed' && onDone) {
        try { await onDone() } catch { result.refreshPending = true }
      } else if (result.status === 'failed' && options.showErrorToast !== false) {
        options.ElMessage?.error(result.error)
      } else if (['timeout', 'unavailable'].includes(result.status) && options.showTimeoutToast !== false) {
        options.ElMessage?.warning(result.error)
      }
      return result
    }).finally(() => {
      if (controllers.get(taskId) === controller) {
        pollPromises.value.delete(taskId)
        controllers.delete(taskId)
      }
    })
    pollPromises.value.set(taskId, promise)
    return promise
  }

  function attachPollIfNeeded(taskId, meta, onDone, options = {}) {
    return pollTask(taskId, meta, onDone, { ...options, showErrorToast: false, showTimeoutToast: false })
  }

  function _recoverAttachTask(taskId, meta, onDone, pollOpts) {
    if (!taskId || recoveredTaskIds.value.has(taskId) || pollPromises.value.has(taskId)) return
    recoveredTaskIds.value.add(taskId)
    void attachPollIfNeeded(taskId, meta, onDone, pollOpts)
  }

  /**
   * 从后端恢复当前集进行中的图片/视频/合成任务，并重新 attach 轮询。
   */
  async function recoverPendingForEpisode(ctx) {
    const {
      dramaId,
      episodeId,
      dramaTitle,
      episodeNumber,
      storyboards = [],
      characters = [],
      scenes = [],
      props = [],
      callbacks = {},
      ElMessage,
    } = ctx

    if (dramaId == null) return

    resetSession()
    const currentSession = session
    const stale = () => currentSession !== readSessionToken() || ctx.stopped?.()
    await reconcileRunningTasks({ dramaId, episodeId })
    if (stale()) return

    const sbIdSet = new Set(storyboards.map((s) => Number(s.id)))
    const charIdSet = new Set(characters.map((c) => Number(c.id)))
    const sceneIdSet = new Set(scenes.map((s) => Number(s.id)))
    const epLabel = dramaTitle
      ? `${dramaTitle} · 第${episodeNumber ?? ''}集`
      : `第${episodeNumber ?? episodeId}集`

    const pollOpts = { ElMessage, showErrorToast: false, showTimeoutToast: false }

    const attachImage = (img) => {
      if (!img || !['pending', 'processing'].includes(img.status)) return
      if (!img.task_id) return

      let resourceType = GEN_RESOURCE.SB_IMAGE
      let resourceId = null
      let label = ''

      if (img.storyboard_id != null && sbIdSet.has(Number(img.storyboard_id))) {
        resourceType = sbImageResourceType(img.frame_type)
        resourceId = Number(img.storyboard_id)
        const sb = storyboards.find((s) => Number(s.id) === resourceId)
        const num = sb?.storyboard_number ?? resourceId
        label = resourceType === GEN_RESOURCE.SB_LAST_IMAGE
          ? `${epLabel} 尾帧 #${num}`
          : resourceType === GEN_RESOURCE.SB_FIRST_IMAGE
            ? `${epLabel} 首帧 #${num}`
            : `${epLabel} 分镜图 #${num}`
      } else if (img.character_id != null && charIdSet.has(Number(img.character_id))) {
        resourceType = GEN_RESOURCE.CHAR_IMAGE
        resourceId = Number(img.character_id)
        const c = characters.find((x) => Number(x.id) === resourceId)
        label = `${epLabel} 角色图: ${c?.name || resourceId}`
      } else if (img.scene_id != null && sceneIdSet.has(Number(img.scene_id))) {
        resourceType = GEN_RESOURCE.SCENE_IMAGE
        resourceId = Number(img.scene_id)
        const s = scenes.find((x) => Number(x.id) === resourceId)
        label = `${epLabel} 场景图: ${s?.location || resourceId}`
      } else {
        return
      }

      const meta = {
        dramaId,
        episodeId,
        dramaTitle,
        episodeNumber,
        resourceType,
        resourceId,
        label,
      }
      const onDone = resourceType.startsWith('sb_')
        ? () => callbacks.onStoryboardMedia?.(resourceId)
        : () => callbacks.onDramaRefresh?.()
      _recoverAttachTask(img.task_id, meta, onDone, pollOpts)
    }

    const attachVideo = (vid) => {
      if (!vid?.storyboard_id || !sbIdSet.has(Number(vid.storyboard_id))) return
      if (!['pending', 'processing'].includes(vid.status)) return
      if (!vid.task_id) return
      const resourceId = Number(vid.storyboard_id)
      const sb = storyboards.find((s) => Number(s.id) === resourceId)
      const num = sb?.storyboard_number ?? resourceId
      const meta = {
        dramaId,
        episodeId,
        dramaTitle,
        episodeNumber,
        resourceType: GEN_RESOURCE.SB_VIDEO,
        resourceId,
        label: `${epLabel} 分镜视频 #${num}`,
      }
      _recoverAttachTask(vid.task_id, meta, () => callbacks.onStoryboardMedia?.(resourceId), pollOpts)
    }

    function attachStory(dramaTasks) {
      const task = dramaTasks.find(t => t.type === 'story_generation' && isActiveTaskStatus(t.status))
      if (task) _recoverAttachTask(task.id, {
        dramaId, dramaTitle, episodeId: episodeId || 0, episodeNumber,
        resourceType: GEN_RESOURCE.GENERATE_STORY, resourceId: Number(dramaId),
        label: `${dramaTitle || '项目'} 生成剧本`,
      }, () => callbacks.onDramaRefresh?.(), pollOpts)
    }

    try {
      // The first story task is bound to the project before episode 1 exists.
      const byProject = taskAPI.listByResource(String(dramaId)).catch(() => [])
      if (!episodeId) {
        const rows = await byProject
        if (!stale()) attachStory(rows || [])
        return
      }
      const [pendingImg, processingImg, processingVid, episodeTasks, dramaTasks] = await Promise.all([
        imagesAPI.list({ drama_id: dramaId, status: 'pending', page_size: 100 }).catch(() => ({ items: [] })),
        imagesAPI.list({ drama_id: dramaId, status: 'processing', page_size: 100 }).catch(() => ({ items: [] })),
        videosAPI.list({ drama_id: dramaId, status: 'processing', page_size: 100 }).catch(() => ({ items: [] })),
        String(episodeId) === String(dramaId) ? byProject : taskAPI.listByResource(String(episodeId)).catch(() => []),
        byProject,
      ])

      if (stale()) return
      attachStory(dramaTasks || [])
      const seenImg = new Set()
      for (const img of [...(pendingImg.items || []), ...(processingImg.items || [])]) {
        const dedupe = `${img.id}:${img.status}`
        if (seenImg.has(dedupe)) continue
        seenImg.add(dedupe)
        attachImage(img)
      }

      for (const vid of processingVid.items || []) {
        attachVideo(vid)
      }

      for (const t of episodeTasks || []) {
        if (!isActiveTaskStatus(t.status)) continue
        if (t.type === 'video_merge') {
          const meta = {
            dramaId,
            episodeId,
            dramaTitle,
            episodeNumber,
            resourceType: GEN_RESOURCE.EPISODE_MERGE,
            resourceId: Number(episodeId),
            label: `${epLabel} 合成视频`,
            taskId: t.id,
          }
          _recoverAttachTask(t.id, meta, () => callbacks.onDramaRefresh?.(), pollOpts)
          continue
        }
        const extractTypeMap = {
          prop_extraction: { resourceType: GEN_RESOURCE.EXTRACT_PROPS, label: `${epLabel} 提取道具` },
          background_extraction: { resourceType: GEN_RESOURCE.EXTRACT_SCENES, label: `${epLabel} 提取场景` },
          storyboard_generation: { resourceType: GEN_RESOURCE.GENERATE_STORYBOARD, label: `${epLabel} AI生成分镜` },
        }
        const extractCfg = extractTypeMap[t.type]
        if (extractCfg) {
          const meta = {
            dramaId,
            episodeId,
            dramaTitle,
            episodeNumber,
            resourceType: extractCfg.resourceType,
            resourceId: Number(episodeId),
            label: extractCfg.label,
            taskId: t.id,
          }
          _recoverAttachTask(t.id, meta, () => callbacks.onDramaRefresh?.(), pollOpts)
        }
      }

      // 角色提取 task 挂在 dramaId 上，同一 taskId 只恢复一次（避免多集重复显示）
      for (const t of dramaTasks || []) {
        if (!isActiveTaskStatus(t.status)) continue
        if (t.type !== 'character_generation') continue
        if (recoveredTaskIds.value.has(t.id)) continue
        if (pollPromises.value.has(t.id)) continue
        const meta = {
          dramaId,
          episodeId,
          dramaTitle,
          episodeNumber,
          resourceType: GEN_RESOURCE.EXTRACT_CHARACTERS,
          resourceId: Number(episodeId),
          label: `${epLabel} 提取角色`,
          taskId: t.id,
        }
        _recoverAttachTask(t.id, meta, () => callbacks.onDramaRefresh?.(), pollOpts)
        break
      }

      const resources = new Map()
      for (const c of characters) resources.set('character_' + c.id, [GEN_RESOURCE.CHAR_IMAGE, c.id, '角色图', c.name])
      for (const s of scenes) resources.set('scene_' + s.id, [GEN_RESOURCE.SCENE_IMAGE, s.id, '场景图', s.location])
      for (const p of props) resources.set(String(p.id), [GEN_RESOURCE.PROP_IMAGE, p.id, '道具图', p.name])
      // Props and frame prompts can have the same numeric ID. Match the type
      // as well as the resource, including when a storyboard has no image yet.
      const ids = new Set([...resources.keys(), ...[...sbIdSet].map(String)])
      const jobs = await taskAPI.activeImages([...ids])
      if (stale()) return
      for (const t of jobs) {
        if (t.type === 'frame_prompt_generation' && sbIdSet.has(Number(t.resource_id)) && isActiveTaskStatus(t.status)) {
          _recoverAttachTask(t.id, {
            dramaId, episodeId, dramaTitle, episodeNumber, resourceType: GEN_RESOURCE.SB_FRAME_PROMPT,
            resourceId: Number(t.resource_id), label: epLabel + ' 帧提示词 #' + t.resource_id,
          }, undefined, pollOpts)
          continue
        }
        const match = resources.get(t.resource_id)
        if (!match || !isActiveTaskStatus(t.status)) continue
        const [resourceType, resourceId, kind, name] = match
        if (t.type !== (resourceType === GEN_RESOURCE.PROP_IMAGE ? 'prop_image_generation' : 'image_generation')) continue
        _recoverAttachTask(t.id, {
          dramaId, episodeId, dramaTitle, episodeNumber, resourceType, resourceId: Number(resourceId),
          label: epLabel + ' ' + kind + ': ' + (name || resourceId),
        }, () => callbacks.onDramaRefresh?.(), pollOpts)
      }
    } catch (e) {
      console.warn('[generationTaskStore] recoverPendingForEpisode failed:', e?.message)
    }
  }

  return {
    GEN_RESOURCE,
    tasks,
    runningTasks,
    markRunning,
    resetSession,
    releaseSubmitting,
    markDone,
    markFailed,
    isRunning,
    getRunningForEpisode,
    getAllRunningTasks,
    pollTask,
    attachPollIfNeeded,
    detachProject,
    recoverPendingForEpisode,
    reconcileRunningTasks,
    stopPollingTask,
    cancelTask,
    clearAllRunningTasks,
    taskKey,
  }
})
