<template>
  <section class="preview-stage" aria-labelledby="tool-media-preview-title">
    <header class="stage-heading">
      <h2 id="tool-media-preview-title" ref="heading" tabindex="-1">结果预览</h2>
      <span v-if="job" class="status" :class="job.status" role="status">
        {{ toolMediaStatusText(job.status) }} · #{{ toolMediaDisplayId(job) }}
      </span>
    </header>
    <Transition name="preview-change">
      <div :key="selectionKey" class="preview-body">
        <div v-if="job" class="preview-frame">
          <img v-if="media === 'image' && job.image_url" :src="job.image_url" :alt="job.prompt || '生成图片'" />
          <video v-else-if="media === 'video' && localVideoUrl(job)" :src="localVideoUrl(job)" controls playsinline />
          <div v-else class="preview-state">
            <GenerationFailureDetails v-if="job.status === 'failed'" :job="job" />
            <template v-else>
              <b>{{ toolMediaStatusText(job.status) }}</b>
              <small>{{ job.task_message || '任务已保存，结果会自动更新。' }}</small>
            </template>
          </div>
        </div>
        <div v-else class="preview-frame preview-state">
          <span aria-hidden="true">{{ media === 'image' ? '▧' : '▷' }}</span>
          <b>{{ busy ? '正在提交任务…' : '等待生成结果' }}</b>
        </div>
        <div v-if="job" class="preview-caption">
          <p>{{ job.prompt || '未填写提示词' }}</p>
          <small>{{ formatChinaDateTime(job.updated_at || job.created_at) }}</small>
        </div>
        <VideoHistoryPrompt
          v-if="media === 'video' && job?.video_generation_id"
          :generation-id="job.video_generation_id"
        />
      </div>
    </Transition>
    <slot />
  </section>
</template>

<script setup>
import { ref } from 'vue'
import GenerationFailureDetails from '@/components/GenerationFailureDetails.vue'
import VideoHistoryPrompt from '@/components/VideoHistoryPrompt.vue'
import { localVideoUrl } from '@/utils/shotPreview'
import { formatChinaDateTime } from '@/utils/time'
import { toolMediaDisplayId, toolMediaStatusText } from '@/utils/toolMediaHistory'

defineProps({
  media: { type: String, required: true },
  job: { type: Object, default: null },
  selectionKey: { type: String, required: true },
  busy: { type: Boolean, default: false },
})

const heading = ref(null)
function reveal() {
  heading.value?.focus({ preventScroll: true })
  heading.value?.scrollIntoView({ block: 'nearest' })
}
defineExpose({ reveal })
</script>

<style scoped>
.preview-stage, .preview-body { display: grid; gap: 12px; min-width: 0; }
.stage-heading { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px; }
h2 { margin: 0; font-size: var(--tool-media-heading-size); line-height: 1.4; }
.status { padding: 4px 9px; border-radius: 6px; background: var(--bg-raised); color: var(--text-primary); font-size: var(--tool-media-detail-size); font-weight: 600; }
.status.completed { color: var(--status-success); }
.status.failed, .status.retryable { color: var(--status-danger); }
.preview-frame { display: grid; place-items: center; min-height: clamp(160px, 24dvh, 260px); overflow: hidden; border: 1px solid var(--border-subtle); border-radius: 12px; background: var(--bg-page); }
.preview-frame img, .preview-frame video { display: block; width: 100%; max-height: min(65dvh, 560px); object-fit: contain; background: #10141d; }
.preview-state { display: grid; align-content: center; gap: 8px; padding: 20px; color: var(--text-secondary); text-align: center; }
.preview-state > span { color: var(--accent); font-size: 2rem; line-height: 1; }
.preview-caption { display: grid; gap: 4px; color: var(--text-regular); font-size: var(--tool-media-text-size); overflow-wrap: anywhere; }
.preview-caption p { margin: 0; }
.preview-caption small, .preview-state > small { color: var(--text-regular); font-size: var(--tool-media-detail-size); }
.preview-state > b, .preview-state :deep(.generation-failure-details > b) { font-size: var(--tool-media-text-size); }
.preview-state :deep(.generation-failure-details :is(p, small, summary, code)),
.preview-state :deep(.generation-failure-trace) { color: var(--text-regular); font-size: var(--tool-media-detail-size); }
.preview-change-enter-active { transition: opacity var(--ui-motion-fast, 140ms) ease-out; }
.preview-change-enter-from { opacity: 0; }
.preview-change-leave-active { display: none; }
</style>
