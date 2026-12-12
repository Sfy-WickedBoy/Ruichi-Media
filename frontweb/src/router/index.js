import { createRouter, createWebHistory } from 'vue-router'
import { routes } from './routes.js'
import { shallowRef } from 'vue'
import { routeDecision, routeScroll } from '@/utils/routePolicy'
import { readAuthUser, readSessionToken } from '@/utils/authUser'
import { confirmProjectNavigation } from '@/utils/projectNavigation'
import { ElMessage } from 'element-plus'
import { clearRouteChunkRetry, isRouteChunkError, recoverRouteChunk } from '@/utils/routeChunkRecovery'

// Preview builds bake a " (preview)" suffix in (Dockerfile.preview's
// PREVIEW_TITLE_BADGE); production builds leave it empty.
const TITLE_BADGE = import.meta.env.VITE_TITLE_BADGE || ''

const router = createRouter({
  history: createWebHistory(import.meta.env.BASE_URL),
  scrollBehavior: routeScroll,
  routes,
})

export const pendingRoute = shallowRef(null)
export const routeError = shallowRef(null)
let routeChunkMessage

router.beforeEach(confirmProjectNavigation)
router.beforeEach(to => {
  const decision = routeDecision(to, readSessionToken(), readAuthUser())
  if (decision === true) {
    pendingRoute.value = to
    routeError.value = null
  }
  return decision
})

router.onError((error, to) => {
  // Never reload a discarded destination after a faster navigation wins.
  if (pendingRoute.value !== to) return
  pendingRoute.value = null
  if (isRouteChunkError(error) && recoverRouteChunk(to.fullPath)) return
  console.error('页面加载失败', error)
  routeError.value = to
  if (!router.currentRoute.value.matched.length) return
  routeChunkMessage?.close()
  routeChunkMessage = ElMessage({
    type: 'error',
    message: '页面加载失败，请检查网络后重试',
    duration: 0,
    showClose: true,
  })
})
router.afterEach((to, from, failure) => {
  if (pendingRoute.value === to) pendingRoute.value = null
  if (failure) return
  document.title = `${to.meta.title} - 瑞池传媒短剧平台${TITLE_BADGE}`
  clearRouteChunkRetry()
  routeChunkMessage?.close()
  routeChunkMessage = undefined
})

export default router
