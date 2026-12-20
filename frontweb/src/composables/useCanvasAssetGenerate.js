import { taskAPI } from '@/api/task'
import { monitorTask, submittedTaskId, requireCompleted } from '@/utils/taskMonitor'
import { characterAPI } from '@/api/characters'
import { sceneAPI } from '@/api/scenes'
import { propAPI } from '@/api/props'
import { CANVAS_NODE_STATUS_LABELS } from '@/composables/useCanvasNodeStatus'

/**
 * 素材参考图生成（含轮询），并同步节点 busy 状态到卡片预览
 */
export async function generateAssetReferenceImage(ctx, { kind, entity, nodeId }) {
  const nodeStatus = ctx?.nodeStatus
  const drama = ctx?.drama?.value
  nodeStatus?.set(nodeId, { step: 'ref_image', message: CANVAS_NODE_STATUS_LABELS.ref_image })

  try {
    let res
    if (kind === 'character') {
      res = await characterAPI.generateImage(entity.id)
    } else if (kind === 'scene') {
      res = await sceneAPI.generateImage({ scene_id: entity.id, drama_id: drama?.id })
    } else {
      res = await propAPI.generateImage(entity.id)
    }

    requireCompleted(await monitorTask(submittedTaskId(res), taskAPI.get, { signal: ctx?.signal }))
    await ctx?.refresh?.(true)
    return { ok: true }
  } finally {
    nodeStatus?.clear(nodeId)
  }
}
