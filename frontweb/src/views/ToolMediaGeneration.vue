<template>
  <main class="media-tool" :class="`is-${media}`">
    <a class="skip-link" href="#media-tool-input">跳到创作输入</a>
    <header class="tool-topbar">
      <div class="tool-topbar-inner">
        <router-link class="brand" to="/" aria-label="返回项目列表">
          <span class="brand-mark"><img src="/brand/richi-logo-color.png" alt="" /></span>
          <span class="brand-copy"><b>瑞池传媒短剧平台</b><small>创作工作台</small></span>
        </router-link>
        <span class="breadcrumb-sep">›</span>
        <span class="page-title">{{ media === 'image' ? '单图生成' : '单视频生成' }}</span>
        <div class="topbar-actions"><router-link to="/ai-tools">返回 AI 工具箱</router-link><AccountBalanceBadge :gpt="isGptImage" /></div>
      </div>
    </header>

    <div class="tool-content">
      <section class="workflow-banner" aria-labelledby="tool-title">
        <div><h1 id="tool-title">{{ media === 'image' ? '生成单张图片' : '直接生成单个视频' }}</h1></div>
        <div v-if="media === 'video'" class="workflow-history-actions">
          <ul aria-label="工作流特点"><li>无需项目</li></ul>
          <button type="button" class="history-jump" aria-controls="tool-generation-history" :aria-expanded="historyExpanded" @click="showGenerationHistory">生成记录</button>
        </div>
      </section>

      <div class="compose-grid">
        <section id="media-tool-input" class="control-panel" tabindex="-1" aria-label="创作输入与生成设置">
          <section v-if="media === 'image'" class="input-section project-section">
            <div class="section-heading"><div><h2>选择项目</h2></div></div>
            <label class="field-label">计费归属项目
              <el-select v-model="dramaId" filterable placeholder="选择项目后读取项目素材" aria-label="计费归属项目">
                <el-option v-for="project in projects" :key="project.id" :label="project.title" :value="project.id" />
              </el-select>
            </label>
            <p class="project-note" :class="{ ready: dramaId }"><span aria-hidden="true">{{ dramaId ? '✓' : '!' }}</span>{{ dramaId ? '新素材会进入该项目素材库。' : '先选择项目，才能提交生成任务。' }}</p>
          </section>

          <section class="input-section mode-section">
            <div class="section-heading"><div><h2>生成方式</h2></div></div>
            <div class="mode-grid" role="radiogroup" aria-label="创作模式">
              <button v-for="item in modes" :key="item.value" type="button" role="radio" :aria-checked="String(mode === item.value)" :class="{ active: mode === item.value }" :disabled="!modeAvailable(item.value)" @click="selectMode(item.value)">
                <b>{{ item.label }}</b><small>{{ modeAvailable(item.value) ? item.hint : '当前模型不支持' }}</small>
              </button>
            </div>
          </section>

          <ToolMediaPrompt
            class="input-section"
            v-model="prompt"
            :media="media"
            :assets="libraryAssets"
            :chosen-ids="chosenAssetIds"
            :reference-document="promptDocument"
            @pick="onPromptAssetPick"
            @references="setPromptReferences"
          />

          <section v-if="media === 'video' || !['text', 'batch'].includes(mode)" class="input-section asset-section">
            <div class="section-heading"><div><h2>素材库</h2></div></div>
            <template v-if="mode === 'first_last'">
              <div class="frame-selectors">
                <ToolAssetSelector v-model="firstFrameAssetId" :drama-id="media === 'image' ? Number(dramaId) || null : null" :types="['image']" :prompt-draggable="media === 'video'" label="首帧（必选）" @selected="applyFirstFrame" @assets-loaded="mergeLibraryAssets" />
                <ToolAssetSelector v-model="lastFrameAssetId" :drama-id="media === 'image' ? Number(dramaId) || null : null" :types="['image']" :prompt-draggable="media === 'video'" label="尾帧（可选）" @selected="applyLastFrame" @assets-loaded="mergeLibraryAssets" />
              </div>
            </template>
            <ToolAssetSelector v-else-if="mode === 'image'" ref="referencePicker" v-model="selectedAssetId" :drama-id="media === 'image' ? Number(dramaId) || null : null" :types="['image']" :prompt-draggable="media === 'video'" label="起始参考图" @selected="applySelectedAsset" @assets-loaded="mergeLibraryAssets" />
            <ToolAssetSelector v-else ref="referencePicker" v-model="selectedAssetIds" multiple :max-selections="assetLimit" :drama-id="media === 'image' ? Number(dramaId) || null : null" :types="media === 'image' ? ['image'] : ['image', 'video', 'audio']" :prompt-draggable="media === 'video'" :label="mode === 'text' ? '可选素材（选用后自动切换多参考）' : '参考素材'" @selection-change="applyMultiAssets" @assets-loaded="mergeLibraryAssets" />
            <div v-if="media === 'video'" class="material-routing" aria-live="polite">
              <p v-if="imageNotice" role="status">ⓘ {{ imageNotice }}</p>
              <p class="material-routing-result">已选 {{ materialRouting.selected.total }} 项：图片 {{ materialRouting.selected.image }}、视频 {{ materialRouting.selected.video }}、音频 {{ materialRouting.selected.audio }}<span v-if="!materialRouting.withinLimits">（超出模型上限，请减少素材）</span></p>
              <p v-if="currentCapability && !currentCapability.supports?.video_reference" class="material-routing-warning">视频参考仅取画面帧，动作与节奏不会保留。</p>
            </div>
            <p v-if="isGptImage && reference.trim()" class="material-routing-warning">GPT 不会使用外部链接，请将图片上传到素材库后选择。</p>
            <details v-if="!isGptImage" class="external-reference">
              <summary>使用公开素材链接</summary>
              <label class="field-label">公开链接
                <el-input v-model="reference" type="url" inputmode="url" name="public_reference_url" autocomplete="off" :placeholder="mode === 'first_last' ? '首帧 URL, 尾帧 URL' : '多个链接用英文逗号分隔…'" />
              </label>
            </details>
          </section>
        </section>

        <section class="spec-panel" aria-labelledby="tool-media-settings-title">
          <div class="input-section settings-section">
            <div class="section-heading"><h2 id="tool-media-settings-title">生成规格</h2></div>
            <label v-if="media === 'image'" class="field-label">模型
              <el-select v-model="model" clearable :placeholder="defaultImageModel?.display_name || '使用当前默认模型'">
                <el-option v-for="item in imageModelOptions" :key="item.model" :label="item.display_name" :value="item.model" />
              </el-select>
            </label>
            <GenerationSettings v-else v-model="videoSettings" :video-capabilities="capabilities" :max-duration="15" include-generation-quote :has-video-input="quoteHasVideoInput" :has-audio-input="quoteHasAudioInput" />
          </div>

          <footer class="submit-bar">
            <p :class="{ ready: canSubmit }" role="status" aria-live="polite"><span aria-hidden="true">{{ canSubmit ? '✓' : '•' }}</span>{{ submitHint }}</p>
            <el-button type="primary" size="large" :loading="running" :disabled="!canSubmit" @click="submit">{{ running ? '正在提交…' : `生成${media === 'image' ? '图片' : '视频'}` }}</el-button>
          </footer>
        </section>
      </div>

      <ToolMediaPreview
        ref="previewPanel"
        class="tool-panel"
        :media="media"
        :job="featured"
        :selection-key="historyKey(featured)"
        :busy="running"
      >
        <div v-if="featured?.status === 'completed'" class="result-actions">
          <el-button type="primary" @click="downloadResult">下载{{ media === 'image' ? '图片' : '视频' }}</el-button>
          <el-button :loading="importing" @click="importAsset">保存到素材库</el-button>
          <el-button v-if="media === 'video'" :loading="importing" @click="continueOmni">带入多镜头创作</el-button>
        </div>
      </ToolMediaPreview>

      <ToolMediaHistory
        id="tool-generation-history"
        ref="historyPanel"
        v-model:expanded="historyExpanded"
        class="tool-panel"
        :media="media"
        :items="items"
        :selected-key="historyKey(featured)"
        :loading="historyLoading"
        @select="selectHistoryItem"
      />
    </div>
  </main>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import request from '@/utils/request'
import { imagesAPI } from '@/api/images'
import { dramaAPI } from '@/api/drama'
import { omniVideoAPI } from '@/api/omniVideo'
import { videosAPI } from '@/api/videos'
import ToolAssetSelector from '@/components/ToolAssetSelector.vue'
import GenerationSettings from '@/components/GenerationSettings.vue'
import AccountBalanceBadge from '@/components/AccountBalanceBadge.vue'
import ToolMediaPrompt from '@/components/toolMedia/ToolMediaPrompt.vue'
import ToolMediaPreview from '@/components/toolMedia/ToolMediaPreview.vue'
import ToolMediaHistory from '@/components/toolMedia/ToolMediaHistory.vue'
import { useSelectableModels } from '@/composables/useModelOptions'
import { imageToolModels, preferredMediaModels } from '@/utils/toolMediaModels'
import { isSeedanceOmniReferenceModel, materialRoutingPreview, referenceImageNotice } from '@/utils/mediaRoutingPreview'
import { chooseToolMediaFeatured, loadToolImages, toolMediaDisplayId, toolMediaHistoryKey } from '@/utils/toolMediaHistory'
import { localVideoUrl } from '@/utils/shotPreview'
import { getDefaultCapabilityModel } from '@/utils/modelSelection'

const props = defineProps({ media: { type: String, required: true } })
const router = useRouter()
const prompt = ref(''), promptDocument = ref({ text: '', refs: [], unresolved: [] }), libraryAssets = ref([]), model = ref(''), reference = ref(''), selectedAssetId = ref(null), selectedAsset = ref(null), selectedAssetIds = ref([]), selectedAssets = ref([]), firstFrameAssetId = ref(null), lastFrameAssetId = ref(null), firstFrameAsset = ref(null), lastFrameAsset = ref(null)
const videoSettings = ref({ video_model: '', duration: 15, resolution: '720p', aspect_ratio: '16:9', upscale_resolution: null, target_fps: null })
const running = ref(false), importing = ref(false), historyLoading = ref(false), historyExpanded = ref(false), items = ref([]), mode = ref('text'), featured = ref(null), currentSubmissionKey = ref(''), projects = ref([]), capabilities = ref([]), dramaId = ref(null)
const imageModelOptions = props.media === 'image' ? useSelectableModels('image', imageToolModels) : ref([])
const defaultImageModel = computed(() => imageModelOptions.value.find(item => item.is_default))
const selectedImageModel = computed(() => imageModelOptions.value.find(item => item.model === model.value) || defaultImageModel.value)
const isGptImage = computed(() => props.media === 'image' && selectedImageModel.value?.provider === 'linkcredit')
const referencePicker = ref(null)
const activeStatuses = new Set(['pending', 'processing', 'sd2_waiting', 'upscale_pending', 'upscaling', 'interpolation_pending', 'interpolating', 'persisting', 'billing_reconciliation'])
let pollTimer = null
let historyVersion = 0
let disposed = false

const modes = computed(() => props.media === 'image' ? [
  { label: '文生图', value: 'text', hint: '只使用提示词', rule: '不需要参考素材。' },
  { label: '单图参考', value: 'image', hint: '保持主体或构图', rule: '请选择一张项目或个人图片。' },
  { label: '多图参考', value: 'multi', hint: '融合多个元素', rule: '可选择多张项目或个人图片。' },
] : [
  { label: '文生视频', value: 'text', hint: '只使用提示词', rule: '不需要参考素材。' },
  { label: '图生视频', value: 'image', hint: '从一张图片起镜', rule: '选择一张图片作为起始参考。' },
  { label: '首尾帧', value: 'first_last', hint: '控制起点与终点', rule: '首帧必选，尾帧可选。' },
  { label: '多参考', value: 'multi', hint: '组合图片、视频、音频', rule: '可选择账号下的项目素材和个人素材。' },
])
const selectedMode = computed(() => modes.value.find((item) => item.value === mode.value) || modes.value[0])
const currentCapability = computed(() => capabilities.value.find((item) => item.model === videoSettings.value.video_model) || null)
const imageNotice = computed(() => {
  const refs = mode.value === 'first_last' ? [firstFrameAsset.value, lastFrameAsset.value]
    : mode.value === 'image' ? [selectedAsset.value] : selectedAssets.value
  return referenceImageNotice(refs, currentCapability.value)
})
const assetLimit = computed(() => props.media === 'image' ? 9 : Number(currentCapability.value?.limits?.total_reference?.max || 15))
const chosenAssetIds = computed(() => new Set([selectedAssetId.value, firstFrameAssetId.value, lastFrameAssetId.value, ...selectedAssetIds.value].filter((id) => Number(id) > 0).map(Number)))
const materialRouting = computed(() => materialRoutingPreview(requestAssets(), currentCapability.value, { audioStrategy: 'reference_only' }))
const quoteHasVideoInput = computed(() => materialRouting.value.sent.video > 0)
const quoteHasAudioInput = computed(() => materialRouting.value.sent.audio > 0)
const externalRefs = computed(() => isGptImage.value ? [] : reference.value.split(',').map((item) => item.trim()).filter(Boolean))
const hasRequiredAssets = computed(() => {
  if (mode.value === 'text' || mode.value === 'batch') return true
  if (mode.value === 'image') return !!selectedAsset.value || externalRefs.value.length > 0
  if (mode.value === 'first_last') return !!firstFrameAsset.value || externalRefs.value.length > 0
  return selectedAssets.value.length > 0 || externalRefs.value.length > 0
})
const hasModel = computed(() => props.media === 'image' || (!!videoSettings.value.video_model && videoSettings.value.video_model !== 'auto'))
const canSubmit = computed(() => !!prompt.value.trim() && (props.media === 'video' || Number(dramaId.value) > 0) && hasRequiredAssets.value && hasModel.value && modeAvailable(mode.value) && materialRouting.value.withinLimits && !running.value)
const submitHint = computed(() => {
  if (props.media === 'image' && !Number(dramaId.value)) return '请选择计费归属项目'
  if (!prompt.value.trim()) return `请填写${props.media === 'image' ? '图片' : '视频'}提示词`
  if (!hasRequiredAssets.value) return selectedMode.value.rule
  if (!hasModel.value) return '请选择可用的视频模型'
  if (!modeAvailable(mode.value)) return '当前模型不支持首尾帧模式，请切换模型或模式'
  if (!materialRouting.value.withinLimits) return `素材数量超过限制：${materialRouting.value.exceeded.map((type) => ({ total: '总数', image: '图片', video: '视频', audio: '音频' })[type]).join('、')}`
  if (['text', 'batch'].includes(mode.value)) return '已就绪 · 不发送参考素材'
  const fallback = materialRouting.value.preprocessedVideos ? `；${materialRouting.value.preprocessedVideos} 个视频仅提取关键帧` : ''
  return `已就绪 · 预计向模型发送 ${materialRouting.value.sent.total} 项${fallback}`
})
// 超分/插帧期间 final local_path 还没写，但基础原片已归档（source/upscale_local_path），
// 用同一个回退逻辑让用户先看原片，不必等后处理完成。
const mediaUrl = (item) => localVideoUrl(item)
const assetUrl = (asset) => asset?.local_path || asset?.url || ''
const applySelectedAsset = (asset) => { selectedAsset.value = asset || null }
const applyMultiAssets = (assets) => { selectedAssets.value = assets || []; if (props.media === 'video' && selectedAssets.value.length && mode.value === 'text') mode.value = 'multi' }
const applyFirstFrame = (asset) => { firstFrameAsset.value = asset || null }
const applyLastFrame = (asset) => { lastFrameAsset.value = asset || null }
const historyKey = (item) => toolMediaHistoryKey(item, props.media)
const historyPanel = ref(null)
const previewPanel = ref(null)

function showGenerationHistory() {
  return historyPanel.value?.open()
}

function selectHistoryItem(item) {
  featured.value = item
  previewPanel.value?.reveal()
}

function mergeLibraryAssets(assets) {
  const merged = new Map(libraryAssets.value.map((asset) => [Number(asset.id), asset]))
  for (const asset of assets || []) if (Number(asset?.id) > 0) merged.set(Number(asset.id), asset)
  libraryAssets.value = [...merged.values()]
}
function includePromptAsset(asset) {
  if (!asset || Number(asset.id) <= 0) return
  const id = Number(asset.id)
  if (!selectedAssetIds.value.map(Number).includes(id)) selectedAssetIds.value = [...selectedAssetIds.value, id]
  if (!selectedAssets.value.some((item) => Number(item.id) === id)) selectedAssets.value = [...selectedAssets.value, asset]
  if (props.media === 'video') mode.value = 'multi'
}
function onPromptAssetPick(asset) { includePromptAsset(asset) }
function setPromptReferences(documentValue) {
  promptDocument.value = documentValue || { text: prompt.value, refs: [], unresolved: [] }
  for (const entry of promptDocument.value.refs || []) includePromptAsset(libraryAssets.value.find((asset) => Number(asset.id) === Number(entry.asset_id)))
}
function selectMode(value) {
  if (value === mode.value) return
  clearReferences()
  mode.value = value
}

function requestAssets() {
  const fromAsset = (asset, usage, index) => ({ asset_id: asset.id, alias: asset.reference_alias || asset.alias || asset.name || `素材${index + 1}`, type: asset.type, usage, role: usage === 'primary' ? 'primary' : 'reference', ordinal: index + 1 })
  if (mode.value === 'text' || mode.value === 'batch') return []
  if (mode.value === 'image') {
    const assets = selectedAsset.value ? [fromAsset(selectedAsset.value, 'primary', 0)] : []
    return [...assets, ...externalRefs.value.slice(0, 1).map((url, index) => ({ url, type: 'image', alias: `外部参考图${index + 1}`, usage: 'primary', role: 'primary', ordinal: assets.length + index + 1 }))]
  }
  if (mode.value === 'first_last') {
    const assets = []
    if (firstFrameAsset.value) assets.push(fromAsset(firstFrameAsset.value, 'first_frame', assets.length))
    else if (externalRefs.value[0]) assets.push({ url: externalRefs.value[0], type: 'image', alias: '外部首帧', usage: 'first_frame', role: 'reference', ordinal: 1 })
    if (lastFrameAsset.value) assets.push(fromAsset(lastFrameAsset.value, 'last_frame', assets.length))
    else if (externalRefs.value[1]) assets.push({ url: externalRefs.value[1], type: 'image', alias: '外部尾帧', usage: 'last_frame', role: 'reference', ordinal: assets.length + 1 })
    return assets
  }
  const assets = selectedAssets.value.map((asset, index) => fromAsset(asset, asset.type === 'video' ? 'motion' : asset.type === 'audio' ? 'ambience' : 'reference', index))
  return [...assets, ...externalRefs.value.map((url, index) => ({ url, type: 'image', alias: `外部参考图${index + 1}`, usage: 'reference', role: 'reference', ordinal: assets.length + index + 1 }))]
}
function modeAvailable(value) { return props.media === 'image' || value !== 'first_last' || !currentCapability.value || !!currentCapability.value.supports?.first_last_frame }
function clearPoll() { window.clearTimeout(pollTimer); pollTimer = null }
function schedulePoll() {
  clearPoll()
  if (!disposed && (items.value.some((item) => activeStatuses.has(item.status)) || activeStatuses.has(featured.value?.status))) pollTimer = window.setTimeout(() => load(true), 4000)
}
async function load(silent = false, preferredFeatured = null) {
  if (disposed) return
  clearPoll()
  const version = ++historyVersion
  if (!silent) historyLoading.value = true
  try {
    if (props.media === 'image') {
      const tracked = preferredFeatured || featured.value
      const rows = await loadToolImages(imagesAPI, dramaId.value, activeStatuses.has(tracked?.status) ? tracked.id : null)
      if (version !== historyVersion) return
      items.value = rows
    } else {
      const [omniResult, legacyResult] = await Promise.allSettled([
        omniVideoAPI.list({ tool_only: 1 }),
        videosAPI.list({ page_size: 30, tool_only: 1 }),
      ])
      if (version !== historyVersion) return
      const omniItems = omniResult.status === 'fulfilled' ? (omniResult.value.items || omniResult.value || []).map((item) => ({ ...item, history_kind: 'omni' })) : []
      const omniGenerationIds = new Set(omniItems.map((item) => Number(item.video_generation_id)).filter(Boolean))
      const legacyItems = legacyResult.status === 'fulfilled' ? (legacyResult.value.items || legacyResult.value || []).filter((item) => !omniGenerationIds.has(Number(item.id))).map((item) => ({ ...item, history_kind: 'legacy', video_generation_id: item.id })) : []
      if (!omniItems.length && !legacyItems.length && omniResult.status === 'rejected' && legacyResult.status === 'rejected') throw omniResult.reason
      items.value = [...omniItems, ...legacyItems].sort((a, b) => new Date(b.updated_at || b.created_at || 0) - new Date(a.updated_at || a.created_at || 0)).slice(0, 30)
    }
    featured.value = chooseToolMediaFeatured(items.value, {
      current: featured.value,
      preferred: preferredFeatured,
      currentSubmissionKey: currentSubmissionKey.value,
      keyOf: historyKey,
      activeStatuses,
    })
  } catch (error) { if (version === historyVersion && !silent) ElMessage.error(error.message || '生成记录加载失败') }
  finally {
    if (version === historyVersion) {
      historyLoading.value = false
      schedulePoll()
    }
  }
}
async function submit() {
  if (!canSubmit.value) return
  const submissionMedia = props.media
  const submissionProject = dramaId.value
  const previousFeatured = featured.value
  featured.value = null
  running.value = true
  try {
    let created = null
    if (props.media === 'image') {
      const refs = requestAssets().map((asset) => asset.asset_id ? assetUrl(selectedAssets.value.find((item) => Number(item.id) === Number(asset.asset_id)) || selectedAsset.value) : asset.url).filter(Boolean)
      created = await imagesAPI.create({
        source_context: 'single_image_tool', drama_id: Number(dramaId.value),
        prompt: prompt.value.trim(), model: selectedImageModel.value?.model,
        image_url: mode.value === 'image' ? refs[0] : undefined,
        reference_images: mode.value === 'multi' ? refs : undefined,
      })
    } else {
      const settings = videoSettings.value || {}
      created = await omniVideoAPI.create({ source_context: 'single_video_tool', prompt: prompt.value.trim(), prompt_document: promptDocument.value, asset_selection_policy: 'all_selected', creation_mode: mode.value === 'first_last' ? 'first_last_frame' : 'multi_reference', model: settings.video_model, duration: settings.duration, resolution: settings.resolution || '720p', aspect_ratio: settings.aspect_ratio || '16:9', upscale_resolution: settings.upscale_resolution || null, target_fps: settings.target_fps || null, audio_strategy: 'reference_only', assets: requestAssets() })
    }
    if (disposed || submissionMedia !== props.media || submissionProject !== dramaId.value) return
    const submittedPreview = props.media === 'video'
      ? { ...created, id: created?.omni_job_id || created?.id, history_kind: 'omni', prompt: prompt.value.trim(), model: created?.resolved_model, created_at: new Date().toISOString(), updated_at: new Date().toISOString() }
      : created
    currentSubmissionKey.value = historyKey(submittedPreview)
    featured.value = submittedPreview
    ElMessage.success('任务已提交，结果会自动刷新')
    await load(true, submittedPreview)
  } catch (error) {
    if (!disposed && submissionMedia === props.media && submissionProject === dramaId.value) featured.value = previousFeatured
    ElMessage.error(error.message || '任务提交失败')
  }
  finally { running.value = false }
}
async function importAsset() {
  importing.value = true
  try {
    const generationId = props.media === 'video' ? featured.value?.video_generation_id || featured.value?.id : featured.value?.id
    const path = props.media === 'image' ? `/assets/import/image/${generationId}` : `/assets/import/video/${generationId}`
    const asset = await request.post(path)
    if (props.media === 'image') void referencePicker.value?.refresh()
    ElMessage.success('已保存到素材库')
    return asset
  } catch (error) { ElMessage.error(error.message || '保存素材失败'); return null }
  finally { importing.value = false }
}
async function continueOmni() { const asset = await importAsset(); if (asset?.id) router.push({ path: '/free-create', query: { asset_id: asset.id } }) }
function downloadResult() {
  const url = props.media === 'image' ? featured.value?.image_url : mediaUrl(featured.value)
  if (!url) return ElMessage.warning('当前结果没有可下载文件')
  const link = document.createElement('a')
  link.href = url
  link.download = `richidrama-${props.media}-${toolMediaDisplayId(featured.value) || 'result'}.${props.media === 'image' ? 'png' : 'mp4'}`
  document.body.appendChild(link)
  link.click()
  link.remove()
}
function clearReferences() { selectedAssetId.value = null; selectedAsset.value = null; selectedAssetIds.value = []; selectedAssets.value = []; firstFrameAssetId.value = null; lastFrameAssetId.value = null; firstFrameAsset.value = null; lastFrameAsset.value = null; reference.value = '' }

watch(() => props.media, () => { featured.value = null; currentSubmissionKey.value = ''; mode.value = 'text'; clearReferences(); load() })
watch(dramaId, () => {
  clearReferences()
  if (props.media !== 'image') return
  items.value = []
  featured.value = null
  currentSubmissionKey.value = ''
  load()
})
watch(() => videoSettings.value.video_model, () => { if (!modeAvailable(mode.value)) mode.value = 'multi' })
onMounted(async () => {
  const [data, modelCapabilities] = await Promise.all([props.media === 'image' ? dramaAPI.list({ page_size: 100 }) : Promise.resolve([]), props.media === 'video' ? omniVideoAPI.capabilities().catch(() => []) : Promise.resolve([])])
  projects.value = data?.items || data || []
  capabilities.value = preferredMediaModels(modelCapabilities)
  if (props.media === 'video' && !capabilities.value.some((item) => item.model === videoSettings.value.video_model)) {
    videoSettings.value = { ...videoSettings.value, video_model: getDefaultCapabilityModel(capabilities.value) }
  }
  await load()
})
onBeforeUnmount(() => {
  disposed = true
  historyVersion++
  clearPoll()
})
</script>

<style scoped>
.media-tool {
  --panel-padding: clamp(16px, 2vw, 24px);
  --panel-gap: clamp(14px, 1.6vw, 22px);
  --tool-media-text-size: 1rem;
  --tool-media-detail-size: .875rem;
  --tool-media-heading-size: 1.125rem;
  min-height: 100dvh;
  padding-bottom: 40px;
  background: var(--bg-page);
  color: var(--text-primary);
}
.skip-link { position: fixed; top: 8px; left: 8px; z-index: 100; transform: translateY(-150%); padding: 8px 12px; border-radius: 8px; background: var(--action-bg); color: var(--accent-contrast); }
.skip-link:focus { transform: translateY(0); }
.tool-topbar { border-bottom: 1px solid var(--border-subtle); background: var(--bg-surface); }
.tool-topbar-inner {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  min-width: 0;
  min-height: 60px;
  width: min(100% - 40px, 1336px);
  margin: auto;
  gap: 12px;
  padding-block: 8px;
}
.brand { display: flex; align-items: center; gap: 8px; color: var(--text-primary); text-decoration: none; }
.brand-mark { width: 34px; height: 34px; }
.brand-mark img { display: block; width: 100%; height: 100%; object-fit: contain; }
.brand-copy { display: grid; line-height: 1.35; }
.brand-copy b { font-size: var(--tool-media-text-size); }
.brand-copy small, .page-title { color: var(--text-regular); font-size: var(--tool-media-detail-size); }
.breadcrumb-sep { color: var(--text-muted); }
.topbar-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 12px; margin-inline-start: auto; }
.topbar-actions > a { color: var(--text-regular); font-size: var(--tool-media-detail-size); text-decoration: none; }
.topbar-actions > a:hover { color: var(--accent); }
.topbar-actions :deep(.account-balance span),
.topbar-actions :deep(.account-balance small) { color: var(--text-regular); font-size: var(--tool-media-detail-size); }

.tool-content { display: grid; gap: var(--panel-gap); width: min(100% - 40px, 1336px); margin: 22px auto 0; }
.workflow-banner { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 12px; min-width: 0; }
.workflow-banner h1 { margin: 0; font-size: clamp(1.375rem, 2.15vw, 1.875rem); line-height: 1.25; }
.workflow-history-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 12px; }
.workflow-banner ul { margin: 0; padding: 0; list-style: none; color: var(--text-regular); font-size: var(--tool-media-detail-size); }
.history-jump { padding: 8px 12px; border: 1px solid var(--border-subtle); border-radius: 8px; background: var(--bg-surface); color: var(--text-regular); font: inherit; font-weight: 600; cursor: pointer; }
.history-jump:hover { background: var(--bg-hover); }

.compose-grid { display: grid; grid-template-columns: minmax(0, 1.7fr) minmax(330px, 1fr); align-items: start; gap: var(--panel-gap); }
.control-panel, .spec-panel, .tool-panel { min-width: 0; border: 1px solid var(--border-subtle); border-radius: 14px; background: var(--bg-surface); box-shadow: var(--shadow-sm); }
.control-panel { display: grid; }
.input-section { display: grid; align-content: start; gap: 12px; min-width: 0; padding: var(--panel-padding); }
.control-panel > .input-section + .input-section, .submit-bar { border-top: 1px solid var(--border-subtle); }
.section-heading h2 { margin: 0; font-size: var(--tool-media-heading-size); line-height: 1.4; }
.field-label { display: grid; gap: 8px; min-width: 0; color: var(--text-primary); font-size: var(--tool-media-detail-size); font-weight: 600; }
.project-note, .material-routing p { margin: 0; color: var(--text-regular); font-size: var(--tool-media-detail-size); line-height: 1.55; }
.project-note { display: flex; align-items: baseline; gap: 8px; }
.project-note.ready { color: var(--text-regular); }

.mode-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
.mode-grid button {
  display: grid;
  align-content: center;
  gap: 4px;
  min-width: 0;
  min-height: 60px;
  padding: 10px 12px;
  border: 1px solid var(--border-subtle);
  border-radius: 9px;
  background: var(--bg-raised);
  color: var(--text-primary);
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: background-color var(--ui-motion-fast, 140ms) ease, border-color var(--ui-motion-fast, 140ms) ease;
}
.mode-grid button:hover:not(:disabled) { border-color: var(--accent); }
.mode-grid button.active { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 10%, var(--bg-raised)); }
.mode-grid button:disabled { color: var(--text-muted); cursor: not-allowed; }
.mode-grid b { font-size: var(--tool-media-text-size); line-height: 1.35; }
.mode-grid small { color: var(--text-regular); font-size: var(--tool-media-detail-size); line-height: 1.5; }
.mode-grid button:disabled small { color: var(--text-muted); }
.history-jump:focus-visible, .mode-grid button:focus-visible, .external-reference summary:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }

.frame-selectors { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); align-items: start; gap: 16px; }
.asset-section :deep(.asset-grid) { grid-template-columns: repeat(auto-fill, minmax(min(100%, 140px), 1fr)); max-height: 270px; overscroll-behavior-y: auto; }
.asset-section :deep(.selector-heading b),
.asset-section :deep(.asset-copy b) { font-size: var(--tool-media-text-size); }
.asset-section :deep(.selector-heading small),
.asset-section :deep(.asset-copy small),
.asset-section :deep(.empty),
.asset-section :deep(.upload-dropzone small),
.asset-section :deep(.selected-summary) { color: var(--text-regular); font-size: var(--tool-media-detail-size); }
.asset-section :deep(.source-tabs .el-radio-button__inner) { font-size: var(--tool-media-detail-size); white-space: normal; line-height: 1.4; }
.asset-section :deep(.asset-copy small) { overflow: visible; white-space: normal; }
.asset-section :deep(.asset-copy b) { white-space: normal; overflow-wrap: anywhere; }
.material-routing { display: grid; gap: 6px; }
.material-routing .material-routing-warning { padding: 8px 10px; border-inline-start: 2px solid var(--status-warning); border-radius: 4px; background: var(--bg-raised); color: var(--text-regular); }
.external-reference { font-size: var(--tool-media-detail-size); }
.external-reference summary { width: fit-content; max-width: 100%; padding-block: 4px; color: var(--text-regular); cursor: pointer; }
.external-reference[open] .field-label { margin-top: 8px; }

.spec-panel :deep(.generation-settings) { grid-template-columns: repeat(2, minmax(0, 1fr)); }
.spec-panel :deep(.ui-choice-field:first-child), .spec-panel :deep(.postprocess-quote) { grid-column: 1 / -1; }
.spec-panel :deep(.ui-choice-field) { position: relative; }
.spec-panel :deep(.ui-choice-field__value) { white-space: normal; overflow-wrap: anywhere; }
.spec-panel :deep(.ui-choice-field__label) { color: var(--text-primary); }
.spec-panel :deep(.ui-choice-field__error),
.spec-panel :deep(.ui-choice-field__option-copy small),
.spec-panel :deep(.postprocess-quote) { font-size: var(--tool-media-detail-size); }
.spec-panel :deep(.postprocess-quote small) { color: var(--text-regular); }
.spec-panel :deep(.postprocess-quote b) { font-size: var(--tool-media-text-size); }
.spec-panel :deep(.ui-choice-field__panel) { position: absolute; inset: calc(100% + 6px) 0 auto; z-index: 20; box-shadow: var(--shadow-lg); }
.submit-bar { display: grid; gap: 10px; padding: 16px var(--panel-padding); }
.submit-bar p { margin: 0; color: var(--text-regular); font-size: var(--tool-media-detail-size); line-height: 1.55; }
.submit-bar p.ready { color: var(--status-success); }
.submit-bar :deep(.el-button) { width: 100%; min-height: 44px; font-size: var(--tool-media-text-size); }

.preview-stage { padding: var(--panel-padding); }
.result-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.result-actions :deep(.el-button) { margin: 0; }
.tool-panel :deep(.video-history-prompt summary),
.tool-panel :deep(.prompt-content p),
.tool-panel :deep(.prompt-content pre),
.tool-panel :deep(.prompt-actions .el-button) { font-size: var(--tool-media-detail-size); }

@media (max-width: 860px) {
  .compose-grid { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 620px) {
  .tool-content, .tool-topbar-inner { width: calc(100% - 28px); }
  .brand-copy, .breadcrumb-sep, .page-title { display: none; }
  .frame-selectors { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 390px) {
  .spec-panel :deep(.generation-settings) { grid-template-columns: minmax(0, 1fr); }
}
</style>
