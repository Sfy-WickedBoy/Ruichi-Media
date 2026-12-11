<template>
  <section class="prompt-section" aria-labelledby="tool-media-prompt-title">
    <h2 id="tool-media-prompt-title">{{ media === 'image' ? '图片提示词' : '视频提示词' }}</h2>
    <OmniAssetPromptEditor
      v-if="media === 'video'"
      v-model="prompt"
      :assets="assets"
      :chosen-ids="chosenIds"
      :reference-document="referenceDocument"
      placeholder="描述视频内容；输入 @ 引用素材，或拖入素材卡"
      @pick="$emit('pick', $event)"
      @references="$emit('references', $event)"
    />
    <el-input
      v-else
      v-model="prompt"
      type="textarea"
      :autosize="{ minRows: 5, maxRows: 12 }"
      name="generation_prompt"
      autocomplete="off"
      aria-labelledby="tool-media-prompt-title"
      placeholder="描述主体、构图和画面风格…"
    />
  </section>
</template>

<script setup>
import OmniAssetPromptEditor from '@/components/OmniAssetPromptEditor.vue'

defineProps({
  media: { type: String, required: true },
  assets: { type: Array, required: true },
  chosenIds: { type: Array, required: true },
  referenceDocument: { type: Object, required: true },
})
defineEmits(['pick', 'references'])
const prompt = defineModel({ type: String, required: true })
</script>

<style scoped>
.prompt-section { display: grid; gap: 12px; min-width: 0; }
h2 { margin: 0; font-size: var(--tool-media-heading-size); line-height: 1.4; }
.prompt-section :deep(.editor) { height: auto; min-height: 0; }
.prompt-section :deep(.drop-status:not(.active)) { display: none; }
.prompt-section :deep(.drop-status.active) {
  position: absolute;
  right: 12px;
  bottom: 10px;
  z-index: 2;
  padding: 6px 8px;
  border-radius: 6px;
  background: var(--bg-surface);
  font-size: var(--tool-media-detail-size);
  line-height: 1.4;
}
.prompt-section :deep(.prompt-rich-editor),
.prompt-section :deep(.el-textarea__inner) {
  min-height: clamp(168px, 26dvh, 220px);
  padding: 14px 16px;
  overscroll-behavior-y: auto;
  font-size: var(--tool-media-text-size);
  line-height: 1.65;
}
.prompt-section :deep(.prompt-rich-editor) { max-height: max(220px, 48dvh); }
.prompt-section :deep(.prompt-rich-editor:empty::before),
.prompt-section :deep(.el-textarea__inner::placeholder),
.prompt-section :deep(.pa-empty),
.prompt-section :deep(.pa-limit) { color: var(--text-regular); }
.prompt-section :deep(.prompt-asset-chip b),
.prompt-section :deep(.pa-name),
.prompt-section :deep(.pa-chosen),
.prompt-section :deep(.pa-empty),
.prompt-section :deep(.pa-limit),
.prompt-section :deep(.reference-warnings) { font-size: var(--tool-media-detail-size); }
.prompt-section :deep(.pa-name) { white-space: normal; overflow-wrap: anywhere; }
</style>
