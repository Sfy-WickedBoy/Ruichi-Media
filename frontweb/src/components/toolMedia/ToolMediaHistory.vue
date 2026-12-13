<template>
  <aside aria-label="生成历史">
    <button
      ref="toggle"
      type="button"
      class="history-toggle"
      aria-controls="tool-media-history-content"
      :aria-expanded="expanded"
      @click="expanded = !expanded"
    >
      <span>最近生成 <small>{{ items.length }}</small></span>
      <span>{{ expanded ? '收起' : '展开' }}</span>
    </button>
    <Transition name="history-reveal">
      <div v-if="expanded" id="tool-media-history-content" class="history-content">
        <div v-if="items.length" class="history-list">
          <article v-for="item in items" :key="toolMediaHistoryKey(item, media)" class="history-entry">
            <button
              type="button"
              class="history-card"
              :aria-pressed="selectedKey === toolMediaHistoryKey(item, media)"
              @click="$emit('select', item)"
            >
              <span class="history-preview">
                <img v-if="media === 'image' && item.image_url" :src="item.image_url" alt="" loading="lazy" />
                <video v-else-if="media === 'video' && localVideoUrl(item)" :src="localVideoUrl(item)" muted preload="metadata" />
                <span v-else aria-hidden="true">●</span>
              </span>
              <span class="history-copy">
                <b>{{ toolMediaStatusText(item.status) }} · #{{ toolMediaDisplayId(item) }}</b>
                <small>{{ item.prompt || '未命名生成' }}</small>
                <small>{{ formatChinaDateTime(item.updated_at || item.created_at) }}</small>
              </span>
            </button>
            <VideoHistoryPrompt v-if="media === 'video' && item.video_generation_id" :generation-id="item.video_generation_id" />
          </article>
        </div>
        <p v-else class="history-empty" role="status">{{ loading ? '正在读取生成记录…' : '还没有生成记录' }}</p>
      </div>
    </Transition>
  </aside>
</template>

<script setup>
import { nextTick, ref } from 'vue'
import VideoHistoryPrompt from '@/components/VideoHistoryPrompt.vue'
import { localVideoUrl } from '@/utils/shotPreview'
import { formatChinaDateTime } from '@/utils/time'
import { toolMediaDisplayId, toolMediaHistoryKey, toolMediaStatusText } from '@/utils/toolMediaHistory'

defineProps({
  media: { type: String, required: true },
  items: { type: Array, required: true },
  selectedKey: { type: String, required: true },
  loading: { type: Boolean, default: false },
})
defineEmits(['select'])
const expanded = defineModel('expanded', { type: Boolean, required: true })
const toggle = ref(null)

async function open() {
  expanded.value = true
  await nextTick()
  toggle.value?.focus({ preventScroll: true })
  toggle.value?.scrollIntoView({ block: 'start' })
}

defineExpose({ open })
</script>

<style scoped>
.history-toggle { display: flex; align-items: center; justify-content: space-between; gap: 12px; width: 100%; padding: 14px 16px; border: 0; border-radius: 12px; background: transparent; color: var(--text-primary); font: inherit; font-weight: 650; cursor: pointer; text-align: left; }
.history-toggle:hover, .history-card:hover { background: var(--bg-hover); }
.history-toggle span:last-child, .history-toggle small { color: var(--text-regular); font-size: var(--tool-media-detail-size); }
.history-toggle small { margin-inline-start: 5px; }
.history-content { padding: 0 16px 16px; }
.history-list { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 230px), 1fr)); gap: 12px; }
.history-entry { display: grid; align-content: start; gap: 6px; min-width: 0; }
.history-card { display: grid; grid-template-columns: 64px minmax(0, 1fr); align-items: center; gap: 10px; width: 100%; padding: 8px; border: 1px solid var(--border-subtle); border-radius: 10px; background: var(--bg-raised); color: var(--text-primary); font: inherit; text-align: left; cursor: pointer; transition: background-color var(--ui-motion-fast, 140ms) ease, border-color var(--ui-motion-fast, 140ms) ease; }
.history-card[aria-pressed="true"] { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 9%, var(--bg-raised)); }
.history-toggle:focus-visible, .history-card:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
.history-preview { display: grid; place-items: center; overflow: hidden; border-radius: 6px; aspect-ratio: 4/3; background: var(--bg-page); color: var(--text-muted); }
.history-preview img, .history-preview video { width: 100%; height: 100%; object-fit: cover; }
.history-copy { display: grid; gap: 3px; min-width: 0; font-size: var(--tool-media-text-size); overflow-wrap: anywhere; }
.history-copy small, .history-empty { color: var(--text-regular); font-size: var(--tool-media-detail-size); }
.history-copy small:first-of-type { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.history-empty { margin: 0; padding: 12px 0 4px; }
.history-reveal-enter-active, .history-reveal-leave-active { transition: opacity var(--ui-motion-fast, 140ms) ease; }
.history-reveal-enter-from, .history-reveal-leave-to { opacity: 0; }
</style>
