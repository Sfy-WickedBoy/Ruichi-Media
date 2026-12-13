import { defineAsyncComponent, h } from 'vue'

export default defineAsyncComponent({
  loader: () => import('./AIConfigContent.vue'),
  loadingComponent: () => h('p', { role: 'status' }, '正在加载 AI 配置…'),
  errorComponent: () => h('p', { role: 'alert' }, 'AI 配置加载失败，请检查网络后重新打开。'),
  timeout: 15000,
})
