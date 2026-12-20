import { readSessionToken } from './authUser.js'
import { isTransient, offline, retryDelay, waitForNetwork } from './networkPolicy.js'

export const queryPendingMessage = '暂时无法确认任务结果，请查询原任务进度，勿重复生成。'

export function submittedTaskId(ack) {
  const id = typeof ack === 'string' ? ack : ack?.task_id ?? ack?.image_generation?.task_id
  if (typeof id === 'string' && /^[\w-]{1,128}$/.test(id)) return id
  throw Object.assign(new Error('未收到任务编号，请先核对提交记录，勿重复生成。'), { code: 'TASK_QUERY_PENDING' })
}

export function requireCompleted(result) {
  if (result?.refreshPending) throw Object.assign(new Error('任务已完成，结果尚未刷新，请先核对'), { code: 'TASK_QUERY_PENDING' })
  if (result?.status === 'completed') return result
  const terminal = ['failed', 'cancelled'].includes(result?.status)
  const message = result?.error || (terminal ? '任务未完成' : queryPendingMessage)
  throw Object.assign(new Error(message), { code: terminal ? 'TASK_ENDED' : 'TASK_QUERY_PENDING' })
}

export function needsConfirmation(error) {
  return isTransient(error) || ['SUBMISSION_UNCONFIRMED', 'TASK_QUERY_PENDING', 'ERR_CANCELED'].includes(error?.code)
}

export function taskResult(task) {
  if (task?.status === 'completed') {
    let result = task.result
    // async_tasks.result stores both JSON records and legacy plain text.
    if (typeof result === 'string' && /^\s*[\[{]/.test(result)) {
      try { result = JSON.parse(result) } catch { /* Keep plain text. */ }
    }
    return { status: 'completed', result }
  }
  const error = task?.error?.message || task?.error || task?.message
  if (['cancelled', 'canceled'].includes(task?.status) || (task?.status === 'failed' && error === '用户已取消')) {
    return { status: 'cancelled', error: error || '任务已取消' }
  }
  if (task?.status === 'failed') return { status: 'failed', error: error || '任务失败' }
  return null
}

// The only action this loop can repeat is reading an existing task ID.
// Keep a wall-clock limit even if a proxy returns errors indefinitely.
export async function monitorTask(taskId, read, {
  maxAttempts = 450, interval = 2000, signal, stopped = () => false,
  wait = waitForNetwork, getSession = readSessionToken, isOffline = offline,
  onTick, onConnection, timeoutMessage = queryPendingMessage,
} = {}) {
  if (!taskId) return { status: 'timeout', error: '缺少任务编号，请核对任务记录' }
  const session = getSession()
  const expired = () => signal?.aborted || stopped() || getSession() !== session
  const paused = { status: 'stopped', error: '已停止查询，任务结果待确认' }
  const deadline = Date.now() + Math.max(1000, maxAttempts * interval)
  let failures = 0
  let delay = interval
  for (let i = 0; i < maxAttempts && Date.now() < deadline; i++) {
    if (expired()) return paused
    if (delay > deadline - Date.now() && failures) break
    try {
      await wait(delay, signal, true)
      if (expired()) return paused
      if (isOffline()) {
        onConnection?.(false)
        failures++
        delay = 15000
        continue
      }
      const task = await read(taskId, signal)
      if (expired()) return paused
      onConnection?.(true)
      const result = taskResult(task)
      failures = 0
      delay = interval
      if (onTick) {
        try { await onTick(task) } catch { /* A view refresh cannot change a task result. */ }
      }
      if (expired()) return paused
      if (result) return result
    } catch (error) {
      if (expired() || error?.code === 'ERR_CANCELED') return paused
      if (!isTransient(error)) {
        return { status: 'unavailable', error: error?.message || queryPendingMessage }
      }
      onConnection?.(false)
      delay = Math.max(interval, retryDelay(error, ++failures + 1))
    }
  }
  return { status: 'timeout', error: timeoutMessage }
}
