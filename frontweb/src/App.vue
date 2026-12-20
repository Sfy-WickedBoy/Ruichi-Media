<template>
  <div class="app">
    <NetworkRecovery />
    <section v-if="activeNotice" class="price-notice-banner" role="status" aria-live="polite">
      <div><strong>{{ activeNotice.title }}</strong><p>{{ activeNotice.body }}</p><small>生效时间：{{ formatChinaDateTime(activeNotice.effective_at) }}</small></div>
      <button type="button" :disabled="acknowledging" @click="acknowledge">{{ acknowledging ? '处理中…' : '我已了解' }}</button>
    </section>
    <div v-if="pendingRoute && route.matched.length" class="route-progress" role="status" :aria-label="'正在打开' + pendingRoute.meta.title"></div>
    <div class="app-view">
      <main v-if="renderFailed || (routeError && !route.matched.length)" class="page-status" role="alert">
        <h1>页面暂时无法打开</h1>
        <p>请检查网络后重试，或返回首页。</p>
        <button type="button" @click="reload">重新加载</button>
        <a href="/">返回首页</a>
      </main>
      <RouterView v-else v-slot="{ Component }">
        <component :is="Component" v-if="Component" :key="viewKey" />
        <div v-else class="startup-status" role="status">
          正在打开{{ pendingRoute?.meta.title || '工作台' }}…
          <button type="button" class="slow-retry" @click="reload">重新加载</button>
        </div>
      </RouterView>
    </div>
  </div>
</template>

<script setup>
import NetworkRecovery from '@/components/NetworkRecovery.vue'
import { computed, onErrorCaptured, ref, watch, onBeforeUnmount } from 'vue'
import { pendingRoute, routeError } from '@/router'
import { useFilmStore } from '@/stores/film'
import { routeViewKey } from '@/utils/routePolicy'
import { readSessionToken } from '@/utils/authUser'
import { useRoute } from 'vue-router'
import request from '@/utils/request'
import { formatChinaDateTime } from '@/utils/time'

const route = useRoute()
const film = useFilmStore()
const viewKey = ref(0)
watch(() => routeViewKey(route), (next, previous) => {
  // Creation assigns a real id to the same working copy. Keep its task and
  // pending edits alive. Opening any other document gets a fresh component.
  if (previous === '/film/new' && film.dramaId && next === `/film/${film.dramaId}`) return
  viewKey.value++
})
const notices = ref([])
const acknowledging = ref(false)
const activeNotice = computed(() => notices.value[0] || null)

const renderFailed = ref(false)
function reload() { window.location.reload() }

onErrorCaptured((error, instance, info) => {
  // A failed event handler should not remove the view and discard edits.
  // Production Vue uses numeric error codes for setup (0) and render (1).
  if (!/^(setup function|render function)$|#runtime-[01]$/.test(info)) return
  console.error('页面渲染失败', error)
  renderFailed.value = true
  return false
})
watch(() => route.path, () => { renderFailed.value = false })

// Wait for a real matched route, never for the startup placeholder. A previous
// account's slow request must not display a banner on a login or password page.
let noticeVersion = 0
const noticeRefresh = ref(0)
const refreshNotices = () => { noticeRefresh.value++ }
window.addEventListener('lmd:network-restored', refreshNotices)
onBeforeUnmount(() => window.removeEventListener('lmd:network-restored', refreshNotices))
watch([() => route.matched[0], noticeRefresh], async ([record], previous, onCleanup) => {
  const token = readSessionToken()
  const version = ++noticeVersion
  if (!record || route.name === 'change-password' || route.meta.public || !token) {
    notices.value = []
    return
  }
  const controller = new AbortController()
  onCleanup(() => controller.abort())
  try {
    const result = await request.get('/notices/active', {
      signal: controller.signal, timeout: 6000, errorHandledLocally: true,
    })
    if (version === noticeVersion && readSessionToken() === token) notices.value = Array.isArray(result) ? result : []
  } catch { /* An optional banner should never block navigation. */ }
}, { immediate: true })

async function acknowledge() {
  if (!activeNotice.value) return
  const noticeId = activeNotice.value.id
  acknowledging.value = true
  try {
    await request.post(`/notices/${noticeId}/acknowledge`)
    noticeVersion++
    notices.value = notices.value.filter((item) => item.id !== noticeId)
  } catch { /* The request interceptor reports failures. */ }
  finally { acknowledging.value = false }
}
</script>

<style>
* {
  box-sizing: border-box;
}
html, body, #app, .app {
  margin: 0;
  padding: 0;
  min-height: 100vh;
  min-height: 100dvh;
  background: var(--bg-page);
  color: var(--text-primary);
}
.app-view{min-height:100vh;min-height:100dvh}
/* Canvas and editor wheels belong to their own panes. Reserve the space
   occupied by the recovery banner even when its receipt list is expanded. */
.app:has(> .network-recovery):has(> .app-view > :is(.film-create, .drama-canvas-page, .creative-board, .omni-page)) {
  display: flex;
  flex-direction: column;
  height: 100dvh;
}
.network-recovery ~ .app-view:has(> :is(.film-create, .drama-canvas-page, .creative-board, .omni-page)) {
  flex: 1 0 min(460px, 65dvh);
  min-height: 0;
}
.network-recovery ~ .app-view > :is(.film-create, .drama-canvas-page, .creative-board, .omni-page) {
  height: 100% !important;
  min-height: 0;
}
.network-recovery ~ .app-view > .creative-board > .canvas-stage { height: calc(100% - 80px); min-height: 0; }
.network-recovery ~ .app-view > .omni-page { display: flex; flex-direction: column; }
.network-recovery ~ .app-view > .omni-page > .workbench { flex: 1 1 0; min-height: 0; height: auto; }
.page-status {
  min-height: 100vh;
  min-height: 100dvh;
  display: grid;
  place-content: center;
  justify-items: center;
  padding: 1.5rem;
  gap: 1rem;
  text-align: center;
}
.page-status h1, .page-status p { margin: 0; }
.page-status h1 { font-size: 1.4rem; }
.page-status p { color: var(--text-muted); }
.page-status a { color: var(--accent); }
.page-status button, .startup-status button {
  padding: .6rem 1.25rem;
  border: 1px solid var(--border-strong);
  border-radius: .5rem;
  color: inherit;
  background: var(--bg-surface);
  cursor: pointer;
}
.route-progress {
  position: sticky;
  top: 0;
  margin-bottom: -3px;
  z-index: 3000;
  height: 3px;
  pointer-events: none;
  background: var(--accent);
  transform-origin: left;
  transform: scaleX(0);
  animation: route-loading 8s .18s ease-out forwards;
}
@keyframes route-loading { from { transform: scaleX(.1); } to { transform: scaleX(.95); } }
@media (prefers-reduced-motion: reduce) { .route-progress { animation: none; transform: scaleX(1); } }
.price-notice-banner{position:relative;z-index:var(--ui-z-sticky,300);display:flex;align-items:flex-start;justify-content:space-between;gap:1.2rem;padding:.85rem clamp(1rem,4vw,3rem);border-bottom:1px solid color-mix(in srgb,var(--status-warning,#d97706) 28%,var(--border-subtle));background:color-mix(in srgb,var(--status-warning,#d97706) 10%,var(--bg-surface));color:var(--text-primary)}
.price-notice-banner div{min-width:0;overflow-wrap:anywhere}.price-notice-banner strong{display:block;font-size:.92rem}.price-notice-banner p{max-width:90rem;margin:.25rem 0;white-space:pre-line;font-size:.82rem;line-height:1.45}.price-notice-banner small{color:var(--text-muted)}.price-notice-banner button{flex:0 0 auto;min-height:2.25rem;padding:.35rem .8rem;border:1px solid color-mix(in srgb,var(--status-warning,#d97706) 45%,var(--border-subtle));border-radius:.45rem;background:var(--bg-surface);color:var(--text-primary);cursor:pointer}.price-notice-banner button:disabled{cursor:wait;opacity:.6}
@media(max-width:48rem){.price-notice-banner{align-items:stretch;flex-direction:column;gap:.6rem}.price-notice-banner button{align-self:flex-start}}
.richi-brand-mark {
  display: inline-block;
  width: 34px;
  height: 34px;
  flex: 0 0 34px;
  overflow: hidden;
  border-radius: 9px;
}
.richi-brand-mark img {
  display: block;
  width: 34px;
  height: auto;
}
.logo:has(.richi-brand-mark) {
  flex-direction: row;
  align-items: center;
  gap: 8px;
  padding-left: 0 !important;
}
.logo:has(.richi-brand-mark)::before {
  display: none !important;
}
.richi-brand-copy {
  display: flex;
  flex-direction: column;
  gap: 1px;
}
</style>
