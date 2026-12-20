import { pendingPreviewStatuses } from './shotPreview.js'
import { requireCompleted, submittedTaskId } from './taskMonitor.js'

function pending(message) {
  return Object.assign(new Error(message), { code: 'TASK_QUERY_PENDING' })
}

// A missing history is not evidence that a storyboard has never been submitted.
export function checkBatchHistory(boards, history, busy) {
  for (const board of boards) {
    const rows = history[board.id]
    if (!Array.isArray(rows)) throw pending('分镜历史未查全，已暂停生成，请先核对结果')
    if (busy(board) || rows.some(row => row.status === 'pending' || pendingPreviewStatuses.has(row.status))) {
      throw pending('分镜 #' + (board.storyboard_number ?? board.id) + ' 有任务正在处理或待确认，请先查询原任务')
    }
  }
}

// Cache reads, prompt generation, and the follow-up image are separate steps.
// Never start another paid step if a read failed or the preceding task is uncertain.
export async function professionalFramePrompt({ frameType, read, submit, poll, check, fallback }) {
  async function cached() {
    const data = await read()
    if (!Array.isArray(data?.frame_prompts)) throw pending('未能确认已有帧提示词，请稍后再查')
    return data.frame_prompts.find(row => row.frame_type === frameType)?.prompt?.trim()
  }
  const existing = await cached()
  await check()
  if (existing) return existing
  const id = submittedTaskId(await submit())
  const task = requireCompleted(await poll(id))
  await check()
  const prompt = task.result?.response?.single_frame?.prompt
  if (typeof prompt === 'string' && prompt.trim()) return prompt.trim()
  return (await cached()) || fallback()
}
