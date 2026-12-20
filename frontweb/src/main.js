import { createApp, h } from 'vue'
// 初始化主题（必须在挂载前执行）
import './composables/useTheme.js'
import { createPinia } from 'pinia'
import {
  ElAlert, ElButton, ElCheckbox, ElCheckboxGroup, ElCol, ElCollapse, ElCollapseItem,
  ElConfigProvider, ElDescriptions, ElDescriptionsItem, ElDialog, ElDrawer, ElDropdown,
  ElDropdownItem, ElDropdownMenu, ElEmpty, ElForm, ElFormItem, ElIcon, ElInput,
  ElInputNumber, ElLink, ElLoading, ElOption, ElOptionGroup, ElPagination, ElProgress,
  ElRadio, ElRadioButton, ElRadioGroup, ElResult, ElRow, ElSelect, ElSkeleton, ElSwitch,
  ElTabPane, ElTabs, ElTag, ElTooltip,
} from 'element-plus'
import 'element-plus/dist/index.css'
import './styles/tokens.css'
import './styles/base.css'
import './styles/theme.css'
import './styles/element-plus.css'
import './styles/overlays.css'
import './styles/workspaces.css'
import zhCn from 'element-plus/dist/locale/zh-cn.mjs'
import { restoreMediaSession } from './utils/mediaSession'
import { installMediaRecovery } from './utils/mediaRecovery'
import { readSessionToken } from './utils/authUser'
import App from './App.vue'
import router from './router'
import request from './utils/request'
import { installNetworkTransport } from './utils/networkTransport'
import projectText from './directives/projectText'
import { installProjectRequestSync } from './utils/projectRequestSync'
import { warnBeforeProjectUnload } from './utils/projectNavigation'

const app = createApp({
  name: 'RootProvider',
  render() {
    return h(
      ElConfigProvider,
      {
        locale: zhCn,
        message: {
          duration: 5000,
          showClose: true,
          offset: 28,
        },
      },
      () => h(App)
    )
  },
})
const pinia = createPinia()
app.directive('project-text', projectText)
installNetworkTransport(request)
installProjectRequestSync(request)
window.addEventListener('beforeunload', warnBeforeProjectUnload)

// Load only the components used by templates. Icons are imported by each view.
for (const component of [
  ElAlert, ElButton, ElCheckbox, ElCheckboxGroup, ElCol, ElCollapse, ElCollapseItem,
  ElDescriptions, ElDescriptionsItem, ElDialog, ElDrawer, ElDropdown, ElDropdownItem,
  ElDropdownMenu, ElEmpty, ElForm, ElFormItem, ElIcon, ElInput, ElInputNumber, ElLink,
  ElOption, ElOptionGroup, ElPagination, ElProgress, ElRadio, ElRadioButton, ElRadioGroup,
  ElResult, ElRow, ElSelect, ElSkeleton, ElSwitch, ElTabPane, ElTabs, ElTag, ElTooltip,
]) app.component(component.name, component)

app.use(ElLoading)
app.use(pinia)
app.use(router)
void restoreMediaSession(request, readSessionToken)
// The cookie refresh listener gets the first chance to handle startup races.
installMediaRecovery()
app.mount('#app')
window.dispatchEvent(new Event('lmd:app-mounted'))
