<template>
  <div class="board-list-page">
    <AppHeader active="boards" :is-admin="isAdmin" />
    <main class="board-list-main">
      <header class="board-list-heading">
        <div>
          <p class="board-list-eyebrow">创作画布</p>
          <h1>我的画布</h1>
          <p class="board-list-lede">从素材出发，自由生成和挑选视频。画布与短剧项目相互独立，可随时回到这里继续。</p>
        </div>
        <el-button type="primary" size="large" @click="createBoard"><el-icon><Plus /></el-icon>新建画布</el-button>
      </header>

      <p v-if="errorMessage" class="board-list-error" role="alert">
          {{ errorMessage }} <el-button @click="loadBoards">重新加载</el-button>
        </p>
      <p v-if="loading" class="board-list-state">正在加载画布…</p>
      <div v-else-if="boards.length" class="board-grid">
        <article v-for="board in boards" :key="board.id" class="board-card">
          <button type="button" class="board-card__open" @click="openBoard(board)">
            <span class="board-card__mark" aria-hidden="true"><el-icon><Grid /></el-icon></span>
            <span class="board-card__copy"><b :title="board.name">{{ board.name }}</b><em>更新于 {{ formatChinaDate(board.updated_at) }}</em></span>
            <span class="board-card__arrow" aria-hidden="true">→</span>
          </button>
          <el-button class="board-card__delete" circle type="danger" plain :icon="Delete" :title="`删除${board.name}`" :aria-label="`删除${board.name}`" @click.stop="removeBoard(board)" />
        </article>
      </div>
      <div v-else class="board-list-state board-list-empty">
        <b>还没有画布</b>
        <span>新建一张纯画布，从素材开始自由创作。</span>
        <el-button type="primary" @click="createBoard">新建画布</el-button>
      </div>
    </main>
  </div>
</template>

<script setup>
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { Delete, Grid, Plus } from '@element-plus/icons-vue'
import AppHeader from '@/components/ui/AppHeader.vue'
import { creativeBoardAPI } from '@/api/creativeBoards'
import { readAuthUser } from '@/utils/authUser'
import { formatChinaDate } from '@/utils/time'
import { promptCreateCreativeBoard } from '@/utils/workspaceEntry'

const router = useRouter()
const isAdmin = computed(() => readAuthUser()?.console_access === true)
const boards = ref([])
const loading = ref(true)
const errorMessage = ref('')

async function loadBoards() {
  loading.value = true
  errorMessage.value = ''
  try {
    boards.value = (await creativeBoardAPI.list({ timeout: 15000, errorHandledLocally: true })) || []
  } catch (error) {
    errorMessage.value = error.message || '画布列表加载失败'
  } finally {
    loading.value = false
  }
}

function openBoard(board) {
  router.push(`/creative-boards/${board.id}`)
}

function createBoard() {
  return promptCreateCreativeBoard(router)
}

async function removeBoard(board) {
  try {
    await ElMessageBox.confirm(`删除“${board.name || '未命名画布'}”？画布会从列表移除，已生成的成片与素材保留，且暂不支持恢复。`, '删除纯画布', { type: 'warning' })
    await creativeBoardAPI.remove(board.id)
    ElMessage.success('画布已删除')
    await loadBoards()
  } catch (_) {}
}

onMounted(loadBoards)
</script>

<style scoped>
.board-list-page { min-height: 100vh; min-height: 100dvh; background: var(--bg-page); color: var(--text-primary); }
.board-list-main {
  max-width: 1600px;
  margin: 0 auto;
  padding: clamp(28px, 4vh, 48px) var(--ui-page-gutter) 48px;
}
.board-list-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 20px;
  padding-bottom: 24px;
  border-bottom: 1px solid var(--border-color);
}
.board-list-eyebrow {
  margin: 0 0 4px;
  font-size: var(--ui-caption);
  color: var(--accent);
  font-weight: 600;
}
.board-list-heading h1 { margin: 0; font-size: var(--ui-page-title); }
.board-list-lede, .board-list-error, .board-list-state {
  color: var(--text-muted);
  font-size: var(--ui-body);
  line-height: 1.6;
}
.board-list-lede { margin: 10px 0 0; }
.board-list-heading .el-icon { margin-inline-end: 6px; }
.board-list-error { margin: 20px 0 0; color: var(--status-danger); }
.board-list-state { display: grid; min-height: 16rem; place-content: center; gap: 8px; text-align: center; }
.board-list-empty b { color: var(--text-primary); font-size: var(--ui-section-title); }
.board-list-empty .el-button { justify-self: center; margin-top: 16px; }
.board-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 17.75rem), 1fr));
  gap: 16px;
  padding-top: 24px;
}
.board-card {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  border: 1px solid var(--border-color);
  border-radius: var(--ui-radius-panel);
  background: var(--bg-surface);
  transition: border-color var(--ui-motion-fast), box-shadow var(--ui-motion-fast);
}
.board-card:is(:hover, :focus-within) {
  border-color: color-mix(in srgb, var(--accent) 60%, var(--border-color));
  box-shadow: var(--shadow-sm);
}
.board-card__open {
  display: grid;
  grid-template-columns: 42px minmax(0, 1fr) auto;
  align-self: stretch;
  align-items: center;
  gap: 12px;
  padding: 20px 10px 20px 16px;
  border: 0;
  border-radius: inherit;
  background: none;
  color: inherit;
  text-align: left;
  cursor: pointer;
}
.board-card__mark {
  display: grid;
  place-items: center;
  height: 42px;
  border-radius: 10px;
  background: color-mix(in srgb, var(--accent) 12%, var(--bg-surface));
  color: var(--accent);
  font-size: 20px;
}
.board-card__copy { display: grid; gap: 5px; min-width: 0; }
.board-card__copy b {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow: hidden;
  overflow-wrap: anywhere;
  font-size: 1rem;
  font-weight: 600;
  line-height: 1.45;
}
.board-card__copy em { color: var(--text-muted); font-size: var(--ui-caption); font-style: normal; font-variant-numeric: tabular-nums; }
.board-card__arrow { color: var(--text-muted); }
.board-card__delete {
  width: 32px;
  height: 32px;
  min-height: 32px;
  margin-right: 12px;
  padding: 0;
}
@media (hover: hover) and (min-width: 52rem) {
  .board-card__delete { opacity: 0; }
  .board-card:is(:hover, :focus-within) .board-card__delete { opacity: 1; }
}
@media (prefers-reduced-motion: no-preference) {
  .board-card__arrow { transition: transform var(--ui-motion-fast) var(--ui-ease-out); }
  .board-card__open:hover .board-card__arrow { transform: translateX(3px); }
}
@media (max-width: 52rem) {
  .board-list-heading { align-items: flex-start; flex-wrap: wrap; gap: 14px; padding-bottom: 16px; }
  .board-grid { gap: 12px; padding-top: 16px; }
  .board-card__open { padding-block: 16px; }
}
</style>
