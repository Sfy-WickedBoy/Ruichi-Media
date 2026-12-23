<template>
  <main class="tool-workbench">
    <header class="workbench-header"><div><el-button text @click="$router.push('/ai-tools')">← AI 工具箱</el-button><p class="breadcrumb">结果自动保存 · 可导入项目</p></div><div class="workbench-title"><span class="title-mark">{{ config.symbol }}</span><div><h1>{{ config.title }}</h1><p>{{ config.description }}</p></div></div><AccountBalanceBadge :gpt="textProviders.get(model || '') === 'linkcredit'" /></header>
    <section class="tool-layout">
      <form class="tool-form" @submit.prevent="run"><div class="panel-kicker"><span>01</span><div><b>创作输入</b></div></div>
        <label>运行标题<el-input v-model="title" :placeholder="`${config.title} · ${formatChinaDate(new Date())}`" /></label>
        <label>计费归属项目<el-select v-model="dramaId" filterable placeholder="请选择项目"><el-option v-for="project in projects" :key="project.id" :label="project.title" :value="project.id" /></el-select><small>本次运行、续写与实际积分只归属此项目。</small></label>
        <label>语言<el-select v-model="language"><el-option label="中文" value="zh"/><el-option label="English" value="en"/><el-option v-if="kind === 'reverse_prompt'" label="双语" value="bilingual"/></el-select></label>
        <label>模型<el-select v-model="model" clearable placeholder="默认（自动选择）"><el-option v-for="item in modelOptions" :key="item" :label="modelLabel(modelNames, item)" :value="item" :title="item" /></el-select></label>
        <label v-if="kind === 'script_analysis' || kind === 'script_analysis_stream'">项目资料<el-input v-model="projectInfo" type="textarea" :rows="3" placeholder="题材、受众、已有设定（可选）" /></label>
        <label v-if="kind === 'script_analysis' || kind === 'script_analysis_stream'">剧本资料<el-input v-model="content" type="textarea" :rows="12" placeholder="粘贴剧本文本" /></label>
        <label v-if="kind === 'script_analysis_stream'">导入 TXT（≤2MB）<input type="file" accept="text/plain,.txt" @change="readTxt" /></label>
        <template v-else-if="kind === 'script_writing'"><label>创意／故事梗概<el-input v-model="content" type="textarea" :rows="8" placeholder="主角、冲突、世界观……" /></label><label>题材<el-input v-model="genre" placeholder="例如：都市悬疑" /></label><label>集数<el-input-number v-model="episodeCount" :min="1" :max="100" /></label></template>
        <template v-else-if="kind === 'reverse_prompt'"><ToolAssetSelector v-model="assetId" label="反推素材" /><small>可从素材库选择或本地上传；视频只分析首、中、尾帧，不上传完整视频。</small></template>
        <el-button native-type="submit" type="primary" :loading="running">{{ config.action }}</el-button>
      </form>
      <aside class="run-history">
        <div class="panel-kicker"><span>02</span><div><b>运行历史</b><small>{{ runs.length }} 条记录</small></div><el-button text @click="load">刷新</el-button></div>
        <button v-for="runItem in runs" :key="runItem.id" class="run-item" :class="{active:active?.id===runItem.id}" @click="open(runItem)">
          <span :class="`dot ${runItem.status}`"></span>
          <div>
            <b>{{ runItem.title || `运行 #${runItem.id}` }}</b>
            <small v-if="runItem.model" :title="runItem.model">{{ modelLabel(modelNames, runItem.model) }}</small>
            <small>{{ statusText(runItem.status) }} · {{ formatChinaDateTime(runItem.updated_at) }}</small>
          </div>
        </button>
        <p v-if="!runs.length" class="history-empty">没有运行记录。首次运行后会出现在这里。</p>
      </aside>
      <section class="result"><div class="result-heading"><div class="panel-kicker"><span>03</span><div><b>成果舞台</b><small>{{ active ? '' : '等待一次运行' }}</small></div></div><div v-if="active"><el-button text @click="copy">复制</el-button><el-button text @click="download">下载结果</el-button><el-button v-if="['script_analysis','script_analysis_stream','script_writing'].includes(active.tool_type) && active.status==='completed'" type="primary" plain size="small" @click="importProject">导入短剧项目</el-button><el-button text type="danger" @click="remove">删除</el-button></div></div><div v-if="active" class="status"><span :class="`dot ${active.status}`"></span>{{ statusText(active.status) }}<span v-if="active.status==='processing'" class="saving">输出将持续保存到本地历史</span><el-button v-if="active.status==='failed'" text @click="retry">重新执行</el-button></div><ToolResultRenderer v-if="active" :run="active" /><div v-else class="empty"><span>◌</span><b>从左侧开始一次运行</b><p>每次运行单独保存，可随时复制、删除或导入项目。</p></div></section>
    </section>
  </main>
</template>
<script setup>
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { toolsAPI } from '@/api/tools'
import { dramaAPI } from '@/api/drama'
import ToolAssetSelector from '@/components/ToolAssetSelector.vue'
import ToolResultRenderer from '@/components/ToolResultRenderer.vue'
import AccountBalanceBadge from '@/components/AccountBalanceBadge.vue'
import { formatChinaDate, formatChinaDateTime } from '@/utils/time'
import { useModelOptions } from '@/composables/useModelOptions'
import { modelLabel } from '@/utils/modelDisplayNames'
const props=defineProps({ kind:{type:String,required:true} })
const modelNames=ref({})
const textProviders=ref(new Map())
const modelOptions=useModelOptions('text',modelNames,textProviders)
const configs={script_analysis:{symbol:'◎',title:'剧本分析',description:'将剧本拆解为项目、角色、场景、道具与镜头建议。',action:'开始分析'},script_analysis_stream:{symbol:'≋',title:'剧本分析（流式）',description:'持续保存增量输出；断线后可从历史继续查看。',action:'开始流式分析'},script_writing:{symbol:'✦',title:'剧本创作',description:'从创意生成分集短剧正文，可再导入项目。',action:'生成剧本'},reverse_prompt:{symbol:'◌',title:'反推提示词',description:'分析图片的主体、构图、镜头、光影与完整提示词。',action:'开始反推'}}
const config=computed(()=>configs[props.kind]||configs.script_analysis),runs=ref([]),active=ref(null),running=ref(false),title=ref(''),language=ref('zh'),model=ref(''),projectInfo=ref(''),content=ref(''),genre=ref(''),episodeCount=ref(1),assetId=ref(null),projects=ref([]),dramaId=ref(null)
const isStreamRun=computed(()=>active.value?.tool_type==='script_analysis_stream')
const display=computed(()=>{if(!active.value)return '';if(isStreamRun.value)return active.value.streamed_text || active.value.output?.raw_json || active.value.error_msg || '正在等待模型输出…';return JSON.stringify(active.value.output || { incremental_text:active.value.streamed_text, error:active.value.error_msg },null,2)})
// 复制面向正文：优先模型原始输出，而不是 pretty JSON。
const copyText=computed(()=>{if(!active.value)return '';const out=active.value.output||{};return out.raw_json || active.value.streamed_text || display.value})
const statusText=(status)=>({pending:'排队中',processing:'处理中',completed:'已完成',failed:'失败'}[status]||status)
let disposed = false
let timer
let historyVersion = 0
let selectionVersion = 0
const isRunning = item => ['pending', 'processing'].includes(item?.status)

async function load() {
  if (disposed) return
  clearTimeout(timer)
  const version = ++historyVersion
  try {
    const items = await toolsAPI.list({ tool_type: props.kind })
    if (disposed || version !== historyVersion) return
    runs.value = items
    const id = active.value?.id
    if (id) {
      const detail = await toolsAPI.get(id)
      if (!disposed && version === historyVersion && id === active.value?.id) active.value = detail
    }
  } catch { /* The request interceptor reports errors. Manual refresh stays available. */ }
  finally {
    if (!disposed && version === historyVersion && (runs.value.some(isRunning) || isRunning(active.value))) {
      timer = setTimeout(load, 2500)
    }
  }
}
async function open(item) {
  const version = ++selectionVersion
  try {
    const detail = await toolsAPI.get(item.id)
    if (!disposed && version === selectionVersion) active.value = detail
  } catch { /* The request interceptor reports errors. */ }
}
async function run(){if(!Number(dramaId.value))return ElMessage.warning('请选择计费归属项目');if((props.kind.includes('script_analysis')||props.kind==='script_writing')&&!content.value.trim())return ElMessage.warning('请先填写剧本或创意');if(props.kind==='reverse_prompt'&&!assetId.value)return ElMessage.warning('请先选择素材');running.value=true;try{const input=props.kind.includes('script_analysis')?{script:content.value,project_info:projectInfo.value,language:language.value}:props.kind==='script_writing'?{premise:content.value,genre:genre.value,episode_count:episodeCount.value,language:language.value}:{language:language.value};const assets=assetId.value?[{asset_id:Number(assetId.value),usage:'source'}]:[];active.value=await toolsAPI.run(props.kind,{title:title.value,model:model.value,language:language.value,drama_id:Number(dramaId.value),input,assets});await load()}catch(e){ElMessage.error(e.message)}finally{running.value=false}}
async function retry(){active.value=await toolsAPI.retry(active.value.id);load()};async function remove(){await toolsAPI.remove(active.value.id);active.value=null;load()};async function importProject(){const drama=await toolsAPI.importDrama(active.value.id,{});ElMessage.success(`已导入项目：${drama.title}`)}
async function copy(){await navigator.clipboard.writeText(copyText.value);ElMessage.success('已复制')};function download(){const blob=new Blob([display.value],{type:'application/json'}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=`${props.kind}-${active.value.id}.json`;a.click();URL.revokeObjectURL(url)}
async function readTxt(event){const file=event.target.files?.[0];event.target.value='';if(!file)return;if(file.size>2*1024*1024)return ElMessage.warning('TXT 单文件不能超过 2MB');try{content.value=await file.text();ElMessage.success(`已载入 ${file.name}`)}catch(_){ElMessage.error('无法读取 TXT 文件')}}
onMounted(() => {
  void load()
  dramaAPI.list({ page_size: 100 }).then(data => {
    if (!disposed) projects.value = data?.items || data || []
  }).catch(() => { /* History is independent of the billing project list. */ })
})
onUnmounted(() => {
  disposed = true
  clearTimeout(timer)
})
</script>
<style scoped>
.tool-workbench {
  --tool-gap: clamp(12px, 1.2vw, 20px);
  display: grid;
  grid-template-rows: auto minmax(0, 1fr);
  gap: var(--tool-gap);
  height: 100vh;
  height: 100dvh;
  padding: var(--tool-gap) clamp(16px, 2vw, 36px);
  color: var(--text-primary);
  font-size: var(--ui-body);
}
.workbench-header, .tool-layout {
  display: grid;
  gap: var(--tool-gap);
  width: 100%;
  min-width: 0;
  max-width: 1620px;
  margin-inline: auto;
}
.workbench-header {
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
  align-items: center;
  padding: 12px 20px;
  border: 1px solid var(--border-color);
  border-radius: var(--ui-radius-panel);
}
.workbench-header > div:first-child .el-button { min-height: 28px; height: auto; padding: 2px 0; }
.workbench-header :deep(.account-balance) { justify-self: end; flex-wrap: wrap; justify-content: center; }
.workbench-title { display: flex; align-items: center; gap: 14px; }
.title-mark, .panel-kicker > span, .empty > span {
  display: grid;
  place-items: center;
  flex: none;
  width: 44px;
  height: 44px;
  border-radius: var(--ui-radius-panel);
  font-size: 20px;
}
.workbench-title h1 { margin: 0; font-size: clamp(1.25rem, 1.7vw, 1.5rem); line-height: 1.35; }
.workbench-title p, .breadcrumb, .tool-workbench small, .history-empty, .empty p {
  margin: 4px 0 0;
  color: var(--text-muted);
  font-size: var(--ui-caption);
  line-height: 1.55;
}
.tool-layout {
  /* 历史列要同时容纳状态、完整时间和系统滚动条。 */
  grid-template-columns: clamp(18rem, 25vw, 23rem) clamp(16.75rem, 21vw, 20rem) minmax(0, 1fr);
  min-height: 0;
}
.tool-form, .run-history, .result {
  min-width: 0;
  min-height: 0;
  padding: clamp(14px, 1.4vw, 24px);
  overflow-y: auto;
  border: 1px solid var(--border-color);
  border-radius: var(--ui-radius-panel);
}
.tool-form, .run-history {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  align-content: start;
  gap: 14px;
}
.panel-kicker, .result-heading {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: var(--ui-control-height);
}
.panel-kicker > span {
  width: 28px;
  height: 28px;
  border-radius: var(--ui-radius-control);
  font-size: 12px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.panel-kicker b { font-size: 1rem; font-weight: 600; }
.panel-kicker small { margin: 0 0 0 8px; }
.panel-kicker .el-button { margin-left: auto; padding-inline: 4px; }
.tool-form > label {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 6px;
  font-weight: 500;
}
.tool-form small { margin: 0; font-weight: 400; }
.tool-form :deep(.el-input__wrapper), .tool-form :deep(.el-select__wrapper) { min-height: var(--ui-control-height); }
.tool-form :deep(.el-input__inner) { height: 32px; }
.tool-form input[type="file"] { max-width: 100%; }
.tool-form :deep(.asset-preview) { grid-template: minmax(0, 1fr) / minmax(0, 1fr); }
.tool-form :deep(.asset-copy b) { font-size: var(--ui-caption); }
.tool-form > .el-button { min-height: 42px; margin-top: 4px; }
.run-history { gap: 8px; }
.run-history .panel-kicker { margin-bottom: 6px; }
.run-history .panel-kicker small { display: inline-block; white-space: nowrap; }
.run-item {
  display: grid;
  grid-template-columns: 8px minmax(0, 1fr);
  align-items: baseline;
  gap: 9px;
  min-width: 0;
  padding: 12px;
  border: 1px solid var(--border-color);
  border-radius: var(--ui-radius-control);
  font-size: var(--ui-body);
  text-align: left;
  overflow-wrap: anywhere;
  cursor: pointer;
}
.run-item b { font-weight: 600; }
.run-item small { display: block; font-variant-numeric: tabular-nums; }
.dot { display: inline-block; width: 8px; height: 8px; flex: none; border-radius: 50%; background: var(--text-muted); }
.dot.processing { background: var(--status-warning); }
.dot.completed { background: var(--status-success); }
.dot.failed { background: var(--status-danger); }
.result { display: flex; flex-direction: column; gap: 14px; }
.result-heading, .status { flex: none; flex-wrap: wrap; }
.result-heading { justify-content: space-between; }
.result-heading > div:not(.panel-kicker) { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; }
.result-heading .el-button { min-height: 34px; height: auto; padding: 6px 10px; margin: 0; }
.status {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--ui-radius-control);
  font-size: var(--ui-caption);
}
.saving { margin-left: auto; color: var(--text-muted); }
/* 结果只保留一层正文滚动，避免 Markdown 再套一层固定高度。 */
.result :deep(.tool-result-renderer) {
  min-height: 12rem;
  max-height: none;
  padding: 16px;
  overflow-wrap: anywhere;
}
.result :deep(.markdown-result) {
  min-height: 0;
  max-height: none;
  padding: 0;
  overflow: visible;
  border: 0;
  background: none;
}
.empty {
  display: grid;
  flex: 1;
  place-content: center;
  justify-items: center;
  min-height: 12rem;
  text-align: center;
}
.empty > span { width: 60px; height: 60px; margin-bottom: 16px; font-size: 32px; }
.empty b { font-size: var(--ui-section-title); font-weight: 600; }

@media (max-width: 1120px) {
  .tool-layout { grid-template-columns: 17.5rem 14rem minmax(0, 1fr); }
  .workbench-header { grid-template-columns: auto minmax(0, 1fr) auto; }
  .workbench-title { justify-self: center; }
  .workbench-header :deep(.account-balance) { max-width: 160px; }
  .run-history .panel-kicker small { display: block; margin: 0; }
}
@media (max-width: 900px) {
  .tool-workbench {
    display: block;
    height: auto;
    min-height: 100vh;
    min-height: 100dvh;
    overflow: visible;
  }
  .workbench-header {
    grid-template-columns: minmax(0, 1fr) auto;
    padding: 14px;
    margin-bottom: var(--tool-gap);
  }
  .workbench-title { grid-column: 1 / -1; grid-row: 2; justify-self: start; }
  .tool-layout {
    grid-template-columns: minmax(0, 1fr);
    height: auto;
    overflow: visible;
  }
  .tool-form,
  .run-history,
  .result {
    max-height: none;
    overflow: visible;
  }
  .result :deep(.tool-result-renderer) {
    flex: auto;
    max-height: none;
    overflow: visible;
  }
  .result :deep(pre) { max-height: none; overflow: auto; }
  .empty { min-height: 16rem; }
}
@media (max-width: 480px) {
  .tool-workbench { padding: 12px; }
  .workbench-header :deep(.account-balance) { max-width: 120px; }
  .result :deep(.result-item dl) { grid-template-columns: minmax(0, 1fr); }
}
</style>
