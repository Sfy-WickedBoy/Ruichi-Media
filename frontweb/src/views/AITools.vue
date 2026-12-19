<template>
  <main class="tools-page">
    <aside class="tool-manifesto">
      <button type="button" class="back-link" @click="$router.push('/')">← 返回主工作台</button>
      <div class="manifesto-copy"><p class="eyebrow">创作工具</p><h1>AI <em>工具箱</em></h1></div>
      <div class="manifesto-flow"><span>输入</span><i></i><span>创作</span><i></i><span>成片</span></div>
      <footer><AccountBalanceBadge /><button type="button" @click="$router.push('/free-create')">进入全能创作 ↗</button></footer>
    </aside>
    <section class="tool-directory" aria-labelledby="tool-directory-title">
      <header><div><h2 id="tool-directory-title">创作能力</h2></div><button type="button" @click="openMediaLibrary">媒体素材库 →</button></header>
      <div class="directory-list">
        <button v-for="(tool, index) in visibleTools" :key="tool.title" type="button" @click="$router.push(tool.to)">
          <span class="directory-index">{{ String(index + 1).padStart(2, '0') }}</span>
          <span class="directory-icon">{{ tool.icon }}</span>
          <span class="directory-copy"><small>{{ tool.label }}</small><b>{{ tool.title }}</b><em>{{ tool.description }}</em></span>
          <span class="directory-io">
            <span><small>输入</small>{{ tool.input }}</span>
            <i aria-hidden="true">→</i>
            <span><small>产出</small>{{ tool.output }}</span>
          </span>
          <span class="directory-arrow">↗</span>
        </button>
      </div>
    </section>
  </main>
</template>
<script setup>
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import AccountBalanceBadge from '@/components/AccountBalanceBadge.vue'
import { audioGenerationAPI } from '@/api/audioGeneration'

const route = useRoute()
const router = useRouter()
const audioGenerationAvailable = ref(false)

function openMediaLibrary() {
  router.push({ path: '/media-library', query: { return_to: route.fullPath } })
}

const tools = [
  { title: '中转图片与素材理解', icon: '◇', tone: 'blue', label: '中转模型', input: '提示词或图片、视频、音频、文件', output: 'GPT / Vega 图片与理解结果', description: '使用已开通的模型，按真实用量结算，结果持久保存。', to: '/ai-tools/relay-models', group: 'visual' },
  { title: '剧本分析', icon: '◎', tone: 'blue', label: '文本策划', input: '剧本与项目设定', output: '角色、场景、镜头建议', description: '把剧本拆解为可制作的结构化信息。', to: '/ai-tools/script-analysis', group: 'writing' },
  { title: '剧本分析（流式）', icon: '≋', tone: 'copper', label: '批量处理', input: '多个 TXT / 剧本', output: '可续写的分析记录', description: '适合长剧本与批量拆解，运行过程持续保存。', to: '/ai-tools/script-analysis-stream', group: 'writing' },
  { title: '剧本创作', icon: '✦', tone: 'green', label: '文本策划', input: '创意、题材、集数', output: '分集短剧正文', description: '从灵感扩写为分集短剧，可导入项目。', to: '/ai-tools/script-writing', group: 'writing' },
  { title: '图片生成', icon: '▣', tone: 'blue', label: '视觉生成', input: '提示词与参考图', output: '图片生成记录', description: '支持文生图、图生图与多参考。', to: '/ai-tools/image-generation', group: 'visual' },
  { title: '视频生成', icon: '▶', tone: 'copper', label: '视频工作流', input: '提示词、首尾帧、参考', output: '视频任务与成片', description: '按模型能力选择文生、图生、首尾帧或多参考模式。', to: '/ai-tools/video-generation', group: 'visual' },
  { title: '音频生成', icon: '♫', tone: 'green', label: '音频创作', input: '声音描述', output: '可试听的音频', description: '用 Seed Audio 1.0 生成对白、音效与背景氛围。', to: '/ai-tools/audio-generation', requiresAudioGeneration: true },
  { title: '视频超分', icon: '↗', label: '画质增强', input: '本地视频', output: '最高 4K 视频', description: '上传已有视频，提升分辨率并下载成片。', to: '/ai-tools/video-upscale', group: 'visual' },
  { title: '视频本地化', icon: '文', tone: 'blue', label: '出海制作', input: '项目视频素材', output: '字幕擦除与译制成片', description: '先擦除原字幕，再翻译配音，结果保存到项目素材库。', to: '/ai-tools/video-localization', group: 'visual' },
  { title: '反推提示词', icon: '◌', tone: 'green', label: '素材分析', input: '图片或视频素材', output: '镜头与风格提示词', description: '从视觉素材提炼主体、构图、光影、运动与完整提示词。', to: '/ai-tools/reverse-prompt', group: 'visual' },
]

const visibleTools = computed(() => tools.filter((tool) => !tool.requiresAudioGeneration || audioGenerationAvailable.value))
onMounted(async () => {
  try {
    const config = await audioGenerationAPI.getConfig()
    audioGenerationAvailable.value = config?.available === true
  } catch (_) {
    audioGenerationAvailable.value = false
  }
})
</script>
<style scoped>
.tools-page {
  display: grid;
  grid-template-columns: clamp(18rem, 27vw, 28rem) minmax(0, 1fr);
  min-height: 100vh;
  min-height: 100dvh;
  font-size: var(--ui-body);
}
.tool-manifesto {
  position: sticky;
  top: 0;
  align-self: start;
  display: flex;
  flex-direction: column;
  gap: 24px;
  min-width: 0;
  height: 100vh;
  height: 100dvh;
  padding: var(--ui-page-gutter);
  overflow-y: auto;
  border-right: 1px solid var(--border-color);
  background:
    radial-gradient(ellipse at 100% 20%, rgb(136 115 244 / 26%), transparent 53%),
    radial-gradient(ellipse at 0 84%, rgb(66 211 199 / 10%), transparent 48%),
    #0c111e;
  color: var(--text-on-media);
}
.back-link, .tool-directory > header button, .tool-manifesto footer > button:last-child {
  align-self: flex-start;
  padding: 8px 0;
  border: 0;
  background: none;
  color: var(--text-muted);
  font-size: var(--ui-body);
  cursor: pointer;
  transition: color var(--ui-motion-fast);
}
.back-link:hover, .tool-directory > header button:hover, .tool-manifesto footer > button:last-child:hover {
  color: var(--accent);
}
.manifesto-copy { margin-top: auto; }
.manifesto-copy .eyebrow { margin: 0 0 8px; font-size: var(--ui-caption); font-weight: 600; }
.manifesto-copy h1 {
  margin: 0;
  font-size: clamp(2rem, 3.2vw, 3.25rem);
  line-height: 1.25;
  letter-spacing: -.025em;
  white-space:nowrap;
}
.manifesto-copy h1 em { font-style: normal; }
.manifesto-flow {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: auto;
  color: var(--text-on-media-muted);
  font-size: var(--ui-caption);
}
.manifesto-flow i { height: 1px; width: 32px; background: rgb(255 255 255 / 32%); }
.tool-manifesto footer { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px; }
.tool-manifesto :deep(.account-balance) {
  flex-wrap: wrap;
  align-items: center;
  border-color: rgb(255 255 255 / 20%);
  background: rgb(255 255 255 / 6%);
  color: var(--text-on-media);
  box-shadow: none;
}
.tool-directory {
  width: 100%;
  max-width: 84rem;
  min-width: 0;
  margin-inline: auto;
  padding: var(--ui-page-gutter);
}
.tool-directory > header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  padding-bottom: 20px;
  border-bottom: 1px solid var(--border-color);
}
.tool-directory h2 { font-size: var(--ui-page-title); margin: 0; }
.directory-list button {
  display: grid;
  grid-template-columns: 24px 44px minmax(0, 1.1fr) minmax(0, 1fr) 20px;
  align-items: center;
  gap: clamp(12px, 1.2vw, 24px);
  width: 100%;
  padding: clamp(14px, 1.8vh, 22px) 8px;
  border: 0;
  border-bottom: 1px solid var(--border-subtle);
  background: transparent;
  color: inherit;
  text-align: left;
  cursor: pointer;
  transition: background-color var(--ui-motion-fast);
}
.directory-list button:is(:hover, :focus-visible) { background: var(--bg-raised); }
.directory-index, .directory-io { font-size: var(--ui-caption); font-variant-numeric: tabular-nums; color: var(--text-muted); }
.directory-icon {
  display: grid;
  place-items: center;
  height: 44px;
  border: 1px solid var(--border-color);
  border-radius: 12px;
  background: var(--bg-surface);
  color: var(--accent);
  font-size: 20px;
  transition: border-color var(--ui-motion-fast), background-color var(--ui-motion-fast);
}
.directory-list button:is(:hover, :focus-visible) .directory-icon {
  background: var(--bg-active);
  border-color: var(--accent);
}
.directory-copy { display: grid; gap: 4px; min-width: 0; }
.directory-copy b { color: var(--text-primary); font-size: var(--ui-section-title); line-height: 1.4; font-weight: 600; }
.directory-copy em { color: var(--text-muted); font-style: normal; line-height: 1.6; }
.directory-io {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
  align-items: center;
  gap: 12px;
  line-height: 1.6;
}
.directory-io small { display: block; margin-bottom: 4px; }
.directory-io > span { color: var(--text-regular); overflow-wrap: anywhere; }
.directory-io i { color: var(--text-faint); font-style: normal; }
.directory-arrow { color: var(--accent); font-size: var(--ui-section-title); }
@media (prefers-reduced-motion: no-preference) {
  .directory-arrow { transition: transform var(--ui-motion-fast) var(--ui-ease-out); }
  .directory-list button:hover .directory-arrow { transform: translate(2px, -2px); }
}
@media (max-width: 64rem) {
  .directory-list button { grid-template-columns: 20px 40px minmax(0, 1fr) 18px; }
  .directory-io { display: none; }
}
@media (max-width: 46rem) {
  .tools-page { display: block; }
  .tool-manifesto {
    position: relative;
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    height: auto;
    gap: 22px 8px;
    padding-block: 12px 24px;
  }
  .tool-manifesto footer { grid-column: 2; grid-row: 1; }
  .back-link { justify-self: start; }
  .manifesto-copy { grid-column: 1 / -1; }
  .manifesto-flow, .tool-manifesto footer :deep(.account-balance) { display: none; }
  .tool-directory > header { padding-bottom: 12px; }
  .directory-list button { gap: 10px; padding-inline: 0; }
  .directory-copy b { font-size: 1rem; }
  .directory-icon { height: 40px; }
}
</style>
