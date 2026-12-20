<template>
  <aside v-if="show" class="network-recovery" aria-label="网络与提交状态">
    <div class="network-line">
      <span role="status" aria-live="polite">
        <strong v-if="disconnected">网络已断开</strong>
        <strong v-else-if="unstable">连接不稳定</strong>
        <strong v-else>操作回执</strong>
        {{ entries.length ? '有 ' + entries.length + ' 项提交需要核对，请勿重复生成。' : '联网后会自动更新进度，请保留当前页面。' }}
      </span>
      <small v-if="unstable && lastTrace">请求编号 {{ lastTrace }}</small>
      <button type="button" :disabled="checking || disconnected" @click="manualRefresh">{{ checking ? '正在查询…' : '重新查询' }}</button>
    </div>
    <details v-if="entries.length">
      <summary>查看操作记录</summary>
      <ul>
        <li v-for="entry in entries" :key="entry.id">
          <span>{{ operationLabel(entry.route) }} · {{ formatChinaDateTime(new Date(entry.created).toISOString()) }} · {{ entry.id }}</span>
          <span>{{ results[entry.id]?.message || '正在核对提交状态…' }}</span>
          <router-link v-if="results[entry.id]?.link" :to="results[entry.id].link">打开项目</router-link>
          <button v-if="results[entry.id]?.reviewable" type="button" @click="forgetSubmission(entry)">已核对，移除提示</button>
        </li>
      </ul>
    </details>
  </aside>
</template>

<script setup>
import { computed, onMounted, onBeforeUnmount, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import request from '@/utils/request'
import { readAuthUser, readSessionToken } from '@/utils/authUser'
import { formatChinaDateTime } from '@/utils/time'
import { forgetSubmission, pendingSubmissions } from '@/utils/submissionJournal'
import { notifyNetwork, offline } from '@/utils/networkPolicy'

const route = useRoute()
const entries = ref([])
const results = ref({})
const disconnected = ref(offline())
const unstable = ref(false)
const checking = ref(false)
const lastTrace = ref('')
let lastRecovery = 0
const show = computed(() => !route.meta.public && (disconnected.value || unstable.value || entries.value.length))
let timer, controller, token, user
let attempt = 0
let prior = new Set()

function operationLabel(path) {
  if (path === '/dramas') return '新建短剧'
  if (path === '/creative-boards') return '新建画布'
  if (path === '/generation/characters') return '提取角色'
  if (path.includes('image')) return '生成图片'
  if (path.includes('video')) return '视频任务'
  return '创作操作'
}

function schedule(delay) {
  clearTimeout(timer)
  if (disconnected.value || route.meta.public || !token || checking.value) return
  timer = setTimeout(refresh, delay)
}

function syncEntries() {
  if (!user || token !== readSessionToken() || user !== readAuthUser()?.id) {
    entries.value = []
    return
  }
  entries.value = pendingSubmissions(user).filter(entry => entry.uncertain || prior.has(entry.id))
  if (entries.value.some(entry => !results.value[entry.id])) schedule(2000)
}

function sessionChanged() {
  const currentToken = route.meta.public ? '' : readSessionToken()
  const currentUser = readAuthUser()?.id
  if (token === currentToken && user === currentUser) return
  controller?.abort()
  clearTimeout(timer)
  controller = null
  checking.value = false
  results.value = {}
  token = currentToken
  user = token && currentUser
  unstable.value = false
  prior = new Set(pendingSubmissions(user).map(entry => entry.id))
  syncEntries()
}

async function query(entry, options) {
  try {
    const info = await request.get('/submission-receipts/' + entry.id, options)
    if (info?.operation_id !== entry.id || info.route !== entry.route) return { message: '回执不匹配，请核对历史记录。' }
    const task = info.task_id ? ' · 任务 ' + info.task_id : ''
    if (info.billing_status === 'pending_reconciliation') return { message: '供应商受理情况待对账，请勿重复生成。' + task, reviewable: true, found: true, dramaId: info.drama_id }
    const state = { completed: '已完成', failed: '任务失败', cancelled: '已取消', canceled: '已取消', processing: '正在处理', pending: '等待处理' }[info.task_status]
    if (state || info.state === 'recorded') {
      const id = Number(info.body?.data?.id)
      const link = info.route === '/dramas' && Number.isSafeInteger(id) && id > 0 ? '/film/' + id : null
      return { message: (state || (info.status_code >= 400 ? '提交未通过' : '已收到提交')) + task, link,
        reviewable: true, found: true, dramaId: info.drama_id, pending: ['processing', 'pending'].includes(info.task_status) }
    }
    return { message: '提交结果尚未确认，请核对任务和账单。' + task, pending: info.state === 'pending', reviewable: info.state === 'unconfirmed' }
  } catch (error) {
    if (error.response?.data?.error?.code === 'RECEIPT_NOT_FOUND') {
      return { message: '暂未查到回执，请先核对项目和任务记录。', pending: true, reviewable: true }
    }
    return { message: '暂时查不到结果，稍后重新查询。', pending: true }
  }
}

async function refresh() {
  if (checking.value || disconnected.value || !token || route.meta.public) return
  const current = controller = new AbortController()
  const options = { signal: current.signal, timeout: 6000, errorHandledLocally: true }
  checking.value = true
  clearTimeout(timer)
  let pending = false
  try {
    if (unstable.value) {
      const me = await request.get('/auth/me', options)
      if (current.signal.aborted || token !== readSessionToken() || !me?.id || (user && me.id !== user)) return
      unstable.value = false
      lastRecovery = Date.now()
      lastTrace.value = ''
      notifyNetwork('network-restored')
    }
    for (const entry of entries.value) {
      if (current.signal.aborted || token !== readSessionToken()) return
      const result = await query(entry, options)
      if (current.signal.aborted || token !== readSessionToken()) return
      if (result.found && !results.value[entry.id]?.found) {
        notifyNetwork('submission-found', { route: entry.route, dramaId: result.dramaId })
      }
      results.value[entry.id] = result
      pending ||= result.pending
    }
  } catch { /* Keep one status line during a network outage. */ }
  finally {
    if (controller === current) {
      checking.value = false
      if ((unstable.value || pending) && attempt < 8) schedule(Math.min(30000, 3000 * 2 ** Math.min(4, attempt++)))
      else attempt = 0
    }
  }
}

function manualRefresh() {
  attempt = 0
  notifyNetwork('query-now')
  void refresh()
}
function failed(event) {
  const trace = event?.detail?.trace
  if (/^[\w-]{8,128}$/.test(trace || '')) lastTrace.value = trace
  if (unstable.value) return
  unstable.value = true
  schedule(Date.now() - lastRecovery < 30000 ? 30000 : 3000)
}
function onOffline() {
  disconnected.value = true
  unstable.value = true
  clearTimeout(timer)
}
function onOnline() {
  disconnected.value = false
  unstable.value = true
  attempt = 0
  void refresh()
}
function onStorage(event) {
  if (!event.key || event.key.startsWith('lmd_auth_')) sessionChanged()
  if (event.key?.startsWith('lmd:submission:')) syncEntries()
}
const events = { 'lmd:network-error': failed, 'lmd:submissions-changed': syncEntries, offline: onOffline, online: onOnline, storage: onStorage }
watch(() => route.path, sessionChanged)
onMounted(() => {
  sessionChanged()
  for (const [name, handler] of Object.entries(events)) window.addEventListener(name, handler)
})
onBeforeUnmount(() => {
  clearTimeout(timer)
  controller?.abort()
  controller = null
  for (const [name, handler] of Object.entries(events)) window.removeEventListener(name, handler)
})
</script>

<style scoped>
.network-recovery { padding: .55rem clamp(.85rem, 3vw, 2rem); color: var(--text-primary); background: color-mix(in srgb, #da931e 11%, var(--bg-surface)); border-bottom: 1px solid #da931e55; font-size: .85rem; line-height: 1.55; overflow-wrap: anywhere; }
.network-line, li { display: flex; flex-wrap: wrap; align-items: center; gap: .35rem 1rem; }
.network-line strong { margin-right: .5rem; }
button, a { border-radius: .45rem; padding: .32rem .65rem; color: inherit; background: var(--bg-surface); border: 1px solid var(--border-color); cursor: pointer; font: inherit; }
button:disabled { opacity: .65; cursor: default; }
summary { cursor: pointer; width: fit-content; margin-top: .35rem; }
ul { padding: 0; margin: 0; max-height: min(24dvh, 12rem); overflow-y: auto; }
li { margin-top: .5rem; border-top: 1px solid var(--border-subtle); padding-top: .5rem; }
</style>
