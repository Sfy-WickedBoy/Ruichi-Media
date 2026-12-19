<template>
  <header class="app-header">
    <div class="app-header__inner">
      <button class="app-header__brand" type="button" aria-label="返回首页" @click="router.push('/')">
        <span class="app-header__mark" aria-hidden="true"><img src="/brand/richi-logo-color.png" alt="" /></span>
        <span><b>瑞池传媒短剧平台</b><small>创作工作台</small></span>
      </button>

      <!-- 标签栏自带全部跳转与创建逻辑，任何页面都能直接渲染，不依赖页面级事件处理器。 -->
      <nav class="app-header__nav" aria-label="主导航">
        <button type="button" :class="{ active: active === 'projects' }" :aria-current="active === 'projects' ? 'page' : undefined" @click="router.push('/')">项目</button>
        <button type="button" :class="{ active: active === 'boards' }" :aria-current="active === 'boards' ? 'page' : undefined" @click="router.push('/creative-boards')">画布</button>
        <button type="button" :class="{ active: active === 'omni' }" :aria-current="active === 'omni' ? 'page' : undefined" @click="startOmniProject(router)">全能创作</button>
        <el-dropdown trigger="click" placement="bottom-start" popper-class="app-header__menu" @command="router.push($event)">
          <button type="button" :class="{ active: active === 'assets' }" :aria-current="active === 'assets' ? 'page' : undefined" @keydown.esc.prevent="closeMenus">素材<em aria-hidden="true">▾</em></button>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item command="/?assets=characters"><el-icon><User /></el-icon>角色素材</el-dropdown-item>
              <el-dropdown-item command="/?assets=scenes"><el-icon><PictureFilled /></el-icon>场景素材</el-dropdown-item>
              <el-dropdown-item command="/?assets=props"><el-icon><Box /></el-icon>道具素材</el-dropdown-item>
              <el-dropdown-item divided command="/media-library"><el-icon><Files /></el-icon>媒体素材库</el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
        <el-dropdown trigger="click" placement="bottom-start" popper-class="app-header__menu" @command="router.push($event)">
          <button type="button" :class="{ active: active === 'tools' }" :aria-current="active === 'tools' ? 'page' : undefined">AI 工具<em aria-hidden="true">▾</em></button>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item v-for="tool in AI_TOOLS" :key="tool.to" :command="tool.to">{{ tool.title }}<small>{{ tool.group }}</small></el-dropdown-item>
              <el-dropdown-item v-if="isAdmin && audioGenerationAvailable" command="/ai-tools/audio-generation">音频生成<small>音频创作</small></el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
        <el-dropdown v-if="isAdmin" trigger="click" placement="bottom-start" popper-class="app-header__menu" @command="router.push($event)">
          <button type="button" :class="{ active: active === 'admin' }" :aria-current="active === 'admin' ? 'page' : undefined">运营<em aria-hidden="true">▾</em></button>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item command="/admin">后台管理</el-dropdown-item>
              <el-dropdown-item command="/admin/costs">消耗与成本</el-dropdown-item>
              <el-dropdown-item command="/admin/operations">运营告警与报表</el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
      </nav>

      <div class="app-header__actions">
        <AccountBalanceBadge />
        <el-dropdown ref="createDropdown" trigger="click" placement="bottom-end" @command="onCreateCommand">
          <el-button type="primary" @keydown.esc.prevent="closeMenus"><el-icon><Plus /></el-icon>新建</el-button>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item command="project"><el-icon><Plus /></el-icon>新建短剧项目</el-dropdown-item>
              <el-dropdown-item command="omni"><el-icon><Files /></el-icon>新建全能项目</el-dropdown-item>
              <el-dropdown-item command="board"><el-icon><Grid /></el-icon>新建纯画布</el-dropdown-item>
              <el-dropdown-item divided command="import" :disabled="importing"><el-icon><Upload /></el-icon>导入项目</el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
        <el-dropdown ref="accountDropdown" trigger="click" placement="bottom-end" @command="onAccountCommand">
          <button class="app-header__account" type="button" aria-label="账户与偏好" @keydown.esc.prevent="closeMenus"><el-icon><UserFilled /></el-icon></button>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item command="theme"><el-icon><Sunny /></el-icon>{{ isDark ? '切换浅色模式' : '切换深色模式' }}</el-dropdown-item>
              <el-dropdown-item command="account"><el-icon><User /></el-icon>账户中心</el-dropdown-item>
              <el-dropdown-item v-if="isAdmin" command="config"><el-icon><Setting /></el-icon>AI 配置</el-dropdown-item>
              <el-dropdown-item v-if="isAdmin" command="group-settings"><el-icon><DataAnalysis /></el-icon>项目分组 API</el-dropdown-item>
              <el-dropdown-item command="deleted"><el-icon><Delete /></el-icon>已删除项目</el-dropdown-item>
              <el-dropdown-item v-if="isAdmin" divided command="admin"><el-icon><DataAnalysis /></el-icon>运营后台</el-dropdown-item>
              <el-dropdown-item divided command="logout"><el-icon><SwitchButton /></el-icon>退出登录</el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
      </div>
    </div>
  </header>
</template>

<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { Box, DataAnalysis, Delete, Files, Grid, PictureFilled, Plus, Setting, Sunny, SwitchButton, Upload, User, UserFilled } from '@element-plus/icons-vue'
import { audioGenerationAPI } from '@/api/audioGeneration'
import { useTheme } from '@/composables/useTheme'
import { signOut } from '@/utils/session'
import { promptCreateCreativeBoard, startOmniProject } from '@/utils/workspaceEntry'
import AccountBalanceBadge from '@/components/AccountBalanceBadge.vue'

const props = defineProps({
  // 当前页面在标签栏中的位置，例如 'projects'、'boards'、'tools'。
  active: { type: String, default: 'projects' },
  importing: { type: Boolean, default: false },
  isAdmin: { type: Boolean, default: false },
})
const router = useRouter()
const { isDark, toggle: toggleTheme } = useTheme()
const createDropdown = ref(null)
const accountDropdown = ref(null)
const audioGenerationAvailable = ref(false)

// 工具箱的完整入口：全部工具都能从标签栏直达，不再需要先进目录页。
const AI_TOOLS = [
  { title: '剧本分析', group: '文本策划', to: '/ai-tools/script-analysis' },
  { title: '剧本分析（流式）', group: '批量处理', to: '/ai-tools/script-analysis-stream' },
  { title: '剧本创作', group: '文本策划', to: '/ai-tools/script-writing' },
  { title: '图片生成', group: '视觉生成', to: '/ai-tools/image-generation' },
  { title: '视频生成', group: '视频工作流', to: '/ai-tools/video-generation' },
  { title: '视频超分', group: '视频工作流', to: '/ai-tools/video-upscale' },
  { title: '视频本地化', group: '视频工作流', to: '/ai-tools/video-localization' },
  { title: '反推提示词', group: '素材分析', to: '/ai-tools/reverse-prompt' },
]

// 需要首页上下文的操作走查询参数，首页读取后自行打开对应面板。
function onCreateCommand(command) {
  if (command === 'board') return promptCreateCreativeBoard(router)
  if (command === 'omni') return startOmniProject(router)
  if (command === 'import') return router.push({ path: '/', query: { import: '1' } })
  return router.push({ path: '/', query: { new: '1' } })
}
function onAccountCommand(command) {
  if (command === 'theme') return toggleTheme()
  if (command === 'account') return router.push('/account')
  if (command === 'admin') return router.push('/admin')
  if (command === 'group-settings') return router.push('/admin?tab=governance&settings=tenants')
  if (command === 'logout') return signOut(router)
  if (command === 'config') return router.push({ path: '/', query: { config: '1' } })
  return router.push({ path: '/', query: { deleted: '1' } })
}

function closeMenus() {
  createDropdown.value?.handleClose?.()
  accountDropdown.value?.handleClose?.()
}

function closeMenusOnEscape(event) {
  if (event.key !== 'Escape') return
  closeMenus()
}

async function loadAudioGenerationAvailability() {
  if (!props.isAdmin) return
  try {
    const config = await audioGenerationAPI.getConfig()
    audioGenerationAvailable.value = config?.available === true
  } catch (_) {
    audioGenerationAvailable.value = false
  }
}

onMounted(() => {
  window.addEventListener('keydown', closeMenusOnEscape, true)
  loadAudioGenerationAvailability()
})
onBeforeUnmount(() => window.removeEventListener('keydown', closeMenusOnEscape, true))
</script>

<style scoped>
.app-header {
  position: relative;
  z-index: var(--ui-z-header);
  min-height: var(--ui-header-height);
  background: var(--bg-surface);
  border-bottom: 1px solid var(--border-subtle);
}
.app-header__inner {
  display: grid;
  grid-template-columns: minmax(max-content, 1fr) auto minmax(max-content, 1fr);
  align-items: center;
  gap: clamp(16px, 2vw, 40px);
  min-height: calc(var(--ui-header-height) - 1px);
  padding: 0 var(--ui-page-gutter);
}
.app-header__brand {
  display: flex;
  align-items: center;
  justify-self: start;
  min-width: 0;
  gap: 10px;
  padding: 0;
  border: 0;
  background: none;
  color: var(--text-primary);
  text-align: left;
  cursor: pointer;
}
.app-header__mark {
  width: 34px;
  height: 34px;
  flex: none;
  overflow: hidden;
}
.app-header__mark img { display: block; width: 100%; }
.app-header__brand span:last-child { display: grid; min-width: 0; gap: 2px; }
.app-header__brand b {
  overflow: hidden;
  font-size: 15px;
  font-weight: 650;
  line-height: 20px;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.app-header__brand small { font-size: 12px; line-height: 16px; color: var(--text-muted); }
.app-header__nav {
  display: flex;
  align-items: center;
  gap: clamp(12px, 1.6vw, 32px);
}
.app-header__nav > button,
.app-header__nav :deep(.el-dropdown > button) {
  display: inline-flex;
  position: relative;
  align-items: center;
  gap: 5px;
  height: 42px;
  padding: 0 4px;
  border: 0;
  background: none;
  color: var(--text-muted);
  font-size: var(--ui-body);
  font-weight: 500;
  line-height: 20px;
  white-space: nowrap;
  cursor: pointer;
  transition: color var(--ui-motion-fast) var(--ui-ease-standard);
}
.app-header__nav button:is(:hover, .active, [aria-expanded="true"]) { color: var(--text-primary); }
.app-header__nav button.active { font-weight: 600; }
.app-header__nav button::after {
  content: '';
  position: absolute;
  inset: auto 4px 0;
  height: 2px;
  border-radius: 2px;
  background: var(--accent);
  transform: scaleX(0);
  transition: transform var(--ui-motion-fast) var(--ui-ease-standard);
}
.app-header__nav button.active::after { transform: scaleX(1); }
.app-header__nav em {
  color: currentColor;
  font-size: 12px;
  line-height: 1;
  font-style: normal;
  transition: transform var(--ui-motion-fast) var(--ui-ease-standard);
}
.app-header__nav button[aria-expanded="true"] em { transform: rotate(180deg); }
.app-header__actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  min-width: 0;
  gap: 10px;
}
.app-header__actions :deep(.account-balance) {
  align-items: center;
  min-height: var(--ui-control-height);
  padding: 4px 12px;
  border-color: var(--border-subtle);
  background: var(--bg-raised);
  box-shadow: none;
}
.app-header__actions :deep(.el-button--primary) {
  height: var(--ui-control-height);
  min-height: var(--ui-control-height);
  padding-inline: 14px;
}
.app-header__actions :deep(.el-button .el-icon) { margin-inline-end: 5px; }
.app-header__account {
  display: grid;
  width: var(--ui-control-height);
  height: var(--ui-control-height);
  place-items: center;
  border: 1px solid var(--border-color);
  border-radius: var(--ui-radius-control);
  background: var(--bg-raised);
  color: var(--text-regular);
  cursor: pointer;
  transition: background-color var(--ui-motion-fast), border-color var(--ui-motion-fast);
}
.app-header__account:hover, .app-header__actions :deep(.account-balance:hover) {
  border-color: var(--border-strong);
  background: var(--bg-hover);
}
@media (max-width: 1120px) {
  .app-header__inner { gap: 12px; padding-inline: 18px; }
  .app-header__nav { gap: 10px; }
  .app-header__actions { gap: 6px; }
  .app-header__actions :deep(.account-balance) { flex-wrap: wrap; justify-content: center; gap: 0 6px; max-width: 208px; }
}
@media (max-width: 960px) {
  .app-header__inner {
    grid-template-columns: minmax(0, 1fr) auto;
    grid-template-areas: "brand actions" "nav nav";
    gap: 4px 8px;
    padding-block: 8px 6px;
  }
  .app-header__brand { grid-area: brand; }
  .app-header__actions { grid-area: actions; }
  .app-header__nav { grid-area: nav; gap: 18px; }
  .app-header__nav > button, .app-header__nav :deep(.el-dropdown > button) { height: 32px; }
}
@media(max-width:720px){
  .app-header__inner{grid-template-rows:34px 26px;grid-template-areas:"brand actions" "nav nav";gap:8px;padding-inline:12px}
  .app-header__brand { gap: 7px; }
  .app-header__brand b { font-size: 13px; line-height: 16px; }
  .app-header__brand small { line-height: 16px; }
  .app-header__mark { width: 30px; height: 30px; }
  .app-header__nav{min-width:0;gap:16px;overflow-x:auto;scrollbar-width:none;}
  .app-header__nav::-webkit-scrollbar { display: none; }
  .app-header__nav > button, .app-header__nav :deep(.el-dropdown > button) {
    flex: none;
    height: 26px;
    padding: 0;
    font-size: var(--ui-caption);
    outline-offset: -2px;
  }
  .app-header__nav button::after { inset-inline: 0; }
  .app-header__actions{gap:5px;min-width:0;--ui-control-height:34px}
  .app-header__actions :deep(.el-dropdown){flex:0 0 auto}
  .app-header__actions :deep(.account-balance) { padding-inline: 6px; }
  .app-header__actions :deep(.account-balance strong) { font-size: 13px; }
  .app-header__actions :deep(.el-button--primary) { padding-inline: 8px; }
}
@media (max-width: 360px) {
  .app-header__brand span:last-child { display: none; }
  .app-header__nav { gap: 10px; }
}
</style>

<!-- 下拉浮层被 teleport 到 body，作用域样式选不中，只能按 popper-class 生效。 -->
<style>
.app-header__menu .el-dropdown-menu__item{display:flex;align-items:center;justify-content:space-between;gap:1.8rem;min-width:11.5rem}
.app-header__menu .el-dropdown-menu__item small{padding-left:.6rem;color:var(--ui-text-3);font-size:var(--ui-caption)}
@media (max-height: 520px) {
  .app-header__menu .el-scrollbar__wrap { max-height: calc(100dvh - 112px); }
}
</style>
