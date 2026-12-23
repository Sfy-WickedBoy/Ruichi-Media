<template>
  <el-drawer v-model="visible" class="gpt-drawer" :title="title" size="min(1060px, 97vw)" append-to-body destroy-on-close @closed="emit('close')">
    <div ref="ledger" class="gpt-ledger">
      <div class="gpt-toolbar">
        <el-button v-if="admin && detail" @click="back">返回成员</el-button>
        <el-date-picker v-model="month" type="month" format="YYYY 年 MM 月" value-format="YYYY-MM" :clearable="false"
          aria-label="选择 GPT 账期" :disabled="saving" @change="changeMonth" />
        <el-button text :disabled="loading" @click="refresh">刷新</el-button>
        <template v-if="admin && !detail">
          <el-button text @click="ratesOpen = !ratesOpen" :aria-expanded="ratesOpen">采购折扣</el-button>
          <el-button class="gpt-end" @click="openUsage()">全部明细</el-button>
        </template>
        <el-button v-if="admin && detail" class="gpt-end" :loading="exporting" @click="download">导出对账单</el-button>
      </div>

      <el-alert v-if="error" :title="error" type="error" :closable="false" />
      <template v-if="admin && !detail">
        <section v-if="ratesOpen" class="gpt-note">
          <p>各站按本月 GPT 刊例金额估算。常规支付 85%，满 3 万元付 80%，超过 5 万元付 78%。以账单为准。</p>
          <p v-if="month <= '2027-01'">GPT-6.3 Astra 暂按 70% 计算至 2027 年 1 月底。修改采购折扣不影响员工积分。</p>
          <div class="gpt-toolbar" v-for="rate in rates" :key="rate.site">
            <span>{{ rate.name }}站 · 刊例 {{ money(rate.list_yuan) }}</span>
            <el-select :aria-label="rate.name + '站采购折扣'" :disabled="saving || loading" :model-value="rate.manual ? rate.pay_percent : 'auto'" @change="changeRate(rate, $event)">
              <el-option :label="`自动估算 ${rate.estimated_percent}%`" value="auto" />
              <el-option v-for="v in [85, 80, 78]" :key="v" :label="`按账单 ${v}%`" :value="v" />
            </el-select>
          </div>
        </section>
        <div class="gpt-toolbar">
          <el-input v-model.trim="keyword" clearable placeholder="查找成员" aria-label="查找成员" @input="clearSelection" />
          <el-select v-model="team" clearable placeholder="全部项目组" aria-label="按项目组筛选" @change="clearSelection">
            <el-option v-for="group in teams" :key="group.id" :label="group.name" :value="group.id" />
          </el-select>
          <span class="gpt-muted">共 {{ members.length }} 人</span>
          <el-button v-if="trialCount" link type="primary" :aria-pressed="trialOnly" @click="toggleTrial">
            {{ trialOnly ? '显示全部' : '试用名单（' + trialCount + '）' }}
          </el-button>
          <el-button v-if="isCurrent" type="primary" class="gpt-end" :disabled="!selected.length || loading" @click="editQuota">
            设置月额度{{ selected.length ? '（' + selected.length + '）' : '' }}
          </el-button>
        </div>
        <p class="gpt-tip">{{ isCurrent ? '勾选成员可统一设置月额度。' : '历史账期仅供查询。' }}1 元刊例价 = {{ ratio }} GPT 积分。{{ trialCount ? '试用积分单独发放，不按月重置。' : '月额度每月重置。' }}</p>
        <div class="gpt-table">
          <el-table ref="membersTable" v-loading="loading" :data="members" row-key="id" empty-text="没有符合条件的成员" @selection-change="selected = $event">
            <el-table-column v-if="isCurrent" type="selection" :selectable="row => row.active" width="42" />
            <el-table-column label="成员" min-width="148">
              <template #default="{ row }">
                <button type="button" class="gpt-member" @click="openUsage(row)">{{ row.display_name || row.username }}</button>
                <small>{{ row.display_name && row.display_name !== row.username ? row.username + ' · ' : '' }}{{ row.tenant_name || '未分组' }}{{ row.active ? '' : ' · 停用' }}</small>
                <small v-for="grant in row.trials" :key="grant.connection_id">{{ trialLabel(grant) }}</small>
              </template>
            </el-table-column>
            <el-table-column label="月额度" min-width="100" align="right"><template #default="{ row }">{{ points(row.monthly_credits) }}</template></el-table-column>
            <el-table-column label="已用" min-width="100" align="right">
              <template #default="{ row }">{{ points(row.used) }}<small v-if="row.frozen">冻结 {{ points(row.frozen) }}</small></template>
            </el-table-column>
            <el-table-column label="可用" min-width="100" align="right"><template #default="{ row }"><b>{{ points(row.available) }}</b></template></el-table-column>
            <el-table-column label="Token" min-width="100" align="right"><template #default="{ row }">{{ points(row.total_tokens) }}<small>{{ row.calls }} 次调用</small></template></el-table-column>
            <el-table-column label="采购成本" min-width="122" align="right">
              <template #default="{ row }">
                {{ money(row.cost_yuan) }}<small v-if="row.calls">{{ row.unpriced ? row.unpriced + ' 笔待核对' : row.confirmed === row.calls ? '已核对' : row.confirmed ? '部分估算' : '估算' }}</small>
              </template>
            </el-table-column>
            <el-table-column label="操作" width="72" align="center"><template #default="{ row }"><el-button link type="primary" @click="openUsage(row)">明细</el-button></template></el-table-column>
          </el-table>
        </div>
      </template>

      <template v-else>
        <div v-if="summary" class="gpt-summary">
          <div v-for="item in totals" :key="item.label"><small>{{ item.label }}</small><strong>{{ points(item.value) }}</strong></div>
        </div>
        <div class="gpt-toolbar">
          <el-input v-model.trim="term" clearable class="gpt-search" :placeholder="admin ? '项目名称或请求编号' : '项目名称'" aria-label="筛选调用记录" @clear="loadUsage(1)" @keyup.enter="loadUsage(1)" />
          <el-select v-model="engine" clearable placeholder="全部模型" aria-label="按模型筛选" @change="loadUsage(1)">
            <el-option v-for="model in models" :key="model.engine" :label="model.model" :value="model.engine" />
          </el-select>
          <el-button @click="loadUsage(1)">查询</el-button>
        </div>
        <p v-if="summary?.trial" class="gpt-tip">{{ trialLabel(summary.trial) }}，一次性额度不按月重发。</p>
        <p class="gpt-tip">按北京时间统计。展开可查看 Token 明细。{{ admin ? '同一预授权下的多次请求只在首笔显示整单扣分。' : '仅扣除本人 GPT 积分。' }}</p>
        <div class="gpt-table">
          <el-table v-loading="loading" :data="usage" empty-text="本月暂无符合条件的调用">
            <el-table-column type="expand" width="40">
              <template #default="{ row }">
                <div class="gpt-breakdown">
                  <div v-if="row.usage" class="gpt-meters">
                    <span v-for="(name, key) in meterLabels" :key="key">{{ name }} <b>{{ points(row.usage[key]) }}</b></span>
                  </div>
                  <p v-else>供应商未返回可核验的完整用量。</p>
                  <p v-if="row.manual_usage">用量来自对账补录。</p>
                  <template v-if="admin">
                    <p>供应商编号 {{ row.provider_request_id || '未返回' }}</p>
                    <p>平台编号 {{ row.request_id }}</p>
                    <p>刊例 {{ money(row.list_yuan) }} × {{ row.pay_percent }}%　预计 {{ money(row.estimated_yuan) }}　实扣 {{ money(row.paid_yuan) }}</p>
                    <el-button v-if="row.call_id" size="small" :disabled="saving" @click="confirmCost(row)">{{ row.paid_yuan == null ? '录入账单实扣' : '更正实扣' }}</el-button>
                  </template>
                </div>
              </template>
            </el-table-column>
            <el-table-column label="时间" min-width="158"><template #default="{ row }">{{ formatChinaDateTime(row.time) }}</template></el-table-column>
            <el-table-column label="项目" min-width="138"><template #default="{ row }">{{ row.project || '未关联项目' }}<small v-if="admin && !member">{{ row.user_name }}</small></template></el-table-column>
            <el-table-column label="模型" min-width="136"><template #default="{ row }">{{ row.model }}<small v-if="admin">{{ row.site }}站</small></template></el-table-column>
            <el-table-column label="Token" min-width="90" align="right"><template #default="{ row }">{{ points(row.total_tokens) }}</template></el-table-column>
            <el-table-column label="扣分" min-width="92" align="right"><template #default="{ row }">{{ points(row.charged) }}<small v-if="row.frozen">冻结 {{ points(row.frozen) }}</small></template></el-table-column>
            <el-table-column label="状态" min-width="82" align="center"><template #default="{ row }">{{ statusLabels[row.status] }}</template></el-table-column>
            <el-table-column v-if="admin" label="采购成本" min-width="118" align="right"><template #default="{ row }">{{ money(row.paid_yuan ?? row.estimated_yuan) }}<small>{{ row.paid_yuan != null ? '实扣' : row.estimated_yuan != null ? '估算' : '未核实' }}</small></template></el-table-column>
          </el-table>
        </div>
        <el-pagination v-if="total > pageSize" small background layout="prev, pager, next" :pager-count="5" :page-size="pageSize" :current-page="page" :total="total" @current-change="loadUsage" />
      </template>
    </div>
  </el-drawer>

  <el-dialog v-model="showQuota" title="统一设置 GPT 月额度" append-to-body width="min(440px, 93vw)" :close-on-click-modal="false" :close-on-press-escape="!saving" :show-close="!saving">
    <el-form label-position="top" @submit.prevent>
      <p class="gpt-tip">{{ selectedNames }}</p>
      <el-form-item label="每人每月积分"><el-input v-model.trim="amount" inputmode="decimal" placeholder="填写积分" /></el-form-item>
      <p class="gpt-tip">{{ equivalent }}从本月起每月按这个额度发放，不结转。已用和冻结积分保留。</p>
      <el-form-item label="调整原因"><el-input v-model.trim="reason" maxlength="120" placeholder="填写调整原因" /></el-form-item>
    </el-form>
    <template #footer><el-button :disabled="saving" @click="showQuota=false">取消</el-button><el-button type="primary" :loading="saving" @click="saveQuota">确认设置</el-button></template>
  </el-dialog>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { ElDatePicker, ElMessage, ElMessageBox, ElTable, ElTableColumn } from 'element-plus'
import { gptAPI } from '@/api/account'
import { formatChinaDateTime } from '@/utils/time'
import { formatCredits, trialLabel } from '@/utils/billingPresentation'
import { createClientRequestId } from '@/utils/requestId'

const props = defineProps({ admin: Boolean })
const emit = defineEmits(['close','account'])
const visible = ref(true)
const ledger = ref()
const detail = ref(!props.admin)
const month = ref(new Intl.DateTimeFormat('sv-SE', { timeZone:'Asia/Shanghai', year:'numeric', month:'2-digit' }).format(new Date()))
const currentMonth = ref(month.value)
const isCurrent = computed(() => month.value === currentMonth.value)
const roster = ref([]), rates = ref([]), ratio = ref(100), ratesOpen = ref(false)
const member = ref(null), personal = ref(null), selected = ref([]), membersTable = ref()
const keyword = ref(''), team = ref(null), term = ref(''), engine = ref('')
const models = ref([]), usage = ref([]), total = ref(0), page = ref(1)
const pageSize = 20
const error = ref(''), loading = ref(false), saving = ref(false), exporting = ref(false)
const showQuota = ref(false), amount = ref(''), reason = ref('')
let version = 0
let submissionId = ''
const statusLabels = { settled:'已结算', released:'已释放', pending:'待对账', reserved:'冻结中' }
const meterLabels = { input_token:'文本输入', input_image_token:'图片输入', cache_token:'缓存输入', output_token:'输出' }
const number = new Intl.NumberFormat('zh-CN', { minimumFractionDigits:2, maximumFractionDigits:6 })
const money = value => value == null ? '—' : '¥' + number.format(value)
const points = value => value == null ? '—' : formatCredits(value)
const title = computed(() => !detail.value ? 'GPT 积分' : (member.value ? (member.value.display_name || member.value.username) + ' · ' : '') + 'GPT 使用明细')
const teams = computed(() => [...new Map(roster.value.map(row => [row.tenant_id ?? 0, { id:row.tenant_id ?? 0, name:row.tenant_name || '未分组' }])).values()])
const trialOnly = ref(false)
const trialCount = computed(() => roster.value.filter(row => row.trials?.length).length)
function toggleTrial() {
  clearSelection()
  trialOnly.value = !trialOnly.value
}
const members = computed(() => roster.value.filter(row =>
  (!trialOnly.value || !trialCount.value || row.trials?.length) &&
  (team.value == null || team.value === '' || (row.tenant_id ?? 0) === team.value) &&
  [row.username, row.display_name].some(n => String(n||'').toLowerCase().includes(keyword.value.toLowerCase()))))
const summary = computed(() => props.admin ? member.value : personal.value)
const totals = computed(() => [
  { label:summary.value?.trial ? '试用额度' : '月额度', value:summary.value?.trial?.credits ?? summary.value?.monthly_credits },
  { label:'已用', value:summary.value?.used ?? summary.value?.total_consumed },
  { label:'冻结', value:summary.value?.frozen },
  { label:'可用', value:summary.value?.available },
])
const selectedNames = computed(() => selected.value.slice(0,3).map(u=>u.display_name||u.username).join('、') + (selected.value.length>3 ? ' 等 ' : '，共 ') + selected.value.length + ' 人')
const validAmount = computed(() => /^\d{1,10}(\.\d{1,4})?$/.test(amount.value))
const equivalent = computed(() => validAmount.value ? '折合刊例价 ' + money(Number(amount.value)/ratio.value) + '。' : '')

async function read(action) {
  const id = ++version
  loading.value = true
  error.value = ''
  try {
    const apply = await action()
    if (id === version) apply()
  } catch (err) {
    if (id === version) error.value = err.message || '暂时无法加载 GPT 账单'
  } finally {
    if (id === version) loading.value = false
  }
}
function clearSelection() {
  membersTable.value?.clearSelection()
  selected.value = []
}
function loadMembers() {
  clearSelection()
  return read(async () => {
    const data = await gptAPI.members({ period:month.value })
    return () => {
      roster.value = data.items
      currentMonth.value = data.current_period
      rates.value = data.rates
      ratio.value = data.points_per_yuan
    }
  })
}
function params() {
  return { period:month.value, user_id:member.value?.id, keyword:term.value || undefined, model:engine.value || undefined }
}
function loadUsage(number=1) {
  return read(async () => {
    const data = await (props.admin ? gptAPI.usage : gptAPI.mine)({ ...params(), page:number, page_size:pageSize })
    return () => {
      if (number !== page.value) ledger.value?.parentElement?.scrollTo({ top: 0 })
      usage.value = data.items
      total.value = data.total
      page.value = data.page
      models.value = data.models
      currentMonth.value = data.current_period
      if (props.admin) {
        if (member.value && data.account) member.value = { ...member.value, ...data.account, used:data.account.total_consumed }
      } else {
        personal.value = data.account
        if (data.account && isCurrent.value) emit('account',data.account)
      }
    }
  })
}
function changeMonth() {
  trialOnly.value = false
  usage.value = []
  roster.value = []
  rates.value = []
  models.value = []
  currentMonth.value = new Intl.DateTimeFormat('sv-SE', { timeZone:'Asia/Shanghai', year:'numeric', month:'2-digit' }).format(new Date())
  personal.value = null
  if (member.value) member.value = {id:member.value.id,display_name:member.value.display_name,username:member.value.username}
  term.value = engine.value = ''
  return detail.value ? loadUsage(1) : loadMembers()
}
function refresh() { return detail.value ? loadUsage(page.value) : loadMembers() }
function openUsage(row=null) {
  ledger.value?.parentElement?.scrollTo({ top: 0 })
  member.value = row
  detail.value = true
  term.value = engine.value = ''
  usage.value = []
  page.value = 1
  loadUsage(1)
}
function back() {
  ledger.value?.parentElement?.scrollTo({ top: 0 })
  detail.value = false
  member.value = null
  loadMembers()
}
function editQuota() {
  amount.value = ''
  reason.value = ''
  submissionId = createClientRequestId()
  showQuota.value = true
}
async function saveQuota() {
  if (!validAmount.value || !reason.value) return ElMessage.warning('请填写非负积分和调整原因')
  if (saving.value || !selected.value.length || !isCurrent.value) return
  saving.value = true
  try {
    const data = await gptAPI.setAllowances({period:month.value,user_ids:selected.value.map(u=>u.id),monthly_credits:amount.value,reason:reason.value,idempotency_key:submissionId})
    ElMessage.success(`已为 ${data.count} 人设置月额度`)
    showQuota.value = false
    await loadMembers()
  } catch (err) { ElMessage.error(err.message || '额度设置失败') }
  finally { saving.value = false }
}
async function changeRate(rate,value) {
  if (saving.value) return
  try {
    await ElMessageBox.confirm(`调整 ${month.value} ${rate.name}站的采购估算，保留已核对的实扣和员工积分。`,'确认调整折扣',{confirmButtonText:'确认',cancelButtonText:'取消'})
    saving.value = true
    await gptAPI.setRate({period:month.value,site:rate.site,pay_percent:value==='auto'?null:value})
    await loadMembers()
  } catch (err) { if (err?.message) ElMessage.error(err.message) }
  finally { saving.value = false }
}
async function confirmCost(row) {
  try {
    const { value } = await ElMessageBox.prompt(`${row.model} · ${row.provider_request_id || row.call_id}。填写账单上的折后人民币金额，仅用于采购对账。`,'核对实扣金额',{
      inputValue:row.paid_yuan == null?'':row.paid_yuan.toFixed(6), inputPlaceholder:'请输入金额（元）', inputPattern:/^\d{1,10}(\.\d{1,6})?$/,
      inputErrorMessage:'请输入非负金额，最多六位小数', confirmButtonText:'保存', cancelButtonText:'取消',
    })
    saving.value = true
    await gptAPI.confirmPayments({period:month.value,items:[{call_id:row.call_id,provider_request_id:row.provider_request_id,previous_yuan:row.paid_yuan,paid_yuan:value}]})
    await loadUsage(page.value)
  } catch (err) { if (err?.message) ElMessage.error(err.message) }
  finally { saving.value = false }
}
async function download() {
  exporting.value = true
  const request = params()
  try {
    const blob = await gptAPI.exportUsage(request)
    const anchor = document.createElement('a')
    anchor.href = URL.createObjectURL(blob)
    anchor.download = `GPT对账-${request.period}.csv`
    anchor.click()
    setTimeout(()=>URL.revokeObjectURL(anchor.href),1000)
  } catch (err) { ElMessage.error(err.message || '导出失败') }
  finally { exporting.value = false }
}
onMounted(refresh)
onBeforeUnmount(()=>{ version++ })
</script>

<style scoped>
.gpt-ledger{display:flex;flex-direction:column;gap:1rem;min-width:0;color:var(--text-primary);font-variant-numeric:tabular-nums}
.gpt-toolbar,.gpt-meters{display:flex;align-items:center;gap:.6rem;flex-wrap:wrap}
.gpt-toolbar .el-button+.el-button{margin-inline-start:0}
.gpt-toolbar :is(.el-input,.el-select),.gpt-toolbar :deep(.el-date-editor){width:11rem;max-width:100%}
.gpt-toolbar .gpt-search{width:15rem}
.gpt-toolbar .gpt-end{margin-left:auto}
.gpt-ledger small,.gpt-muted,.gpt-tip{color:var(--text-muted);font-size:13px;line-height:1.55}
.gpt-ledger small{display:block}
.gpt-member{font:inherit;font-weight:600;color:inherit;text-align:left;appearance:none;cursor:pointer;border:0;background:none;padding:0;overflow-wrap:anywhere;max-width:100%}
.gpt-member:hover,.gpt-member:focus-visible{color:var(--el-color-primary);text-decoration:underline}
.gpt-tip{margin:0 0 .4rem;overflow-wrap:anywhere}
.gpt-note,.gpt-breakdown{display:grid;gap:.6rem;padding:1rem;background:var(--bg-hover);font-size:13px;line-height:1.65;overflow-wrap:anywhere}
.gpt-note p,.gpt-breakdown p{margin:0}
.gpt-table{width:100%;min-width:0;max-width:100%;overflow-x:auto}
.gpt-table :deep(.el-table .cell){overflow-wrap:anywhere;word-break:normal}
.gpt-meters{gap:1.25rem}
.gpt-breakdown{justify-items:start;min-width:0}
.gpt-summary{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:.8rem;padding:1rem 0;border-block:1px solid var(--border-subtle)}
.gpt-summary strong{display:block;font-size:1.3rem;line-height:1.55;overflow-wrap:anywhere}
.gpt-ledger .el-pagination{justify-content:center;flex-wrap:wrap;gap:.4rem;padding:.4rem 0}
:global(.gpt-drawer .el-drawer__header){margin-bottom:0}
:global(.gpt-drawer .el-drawer__body){overflow-y:auto;overflow-x:hidden}
@media(max-width:45rem){
  .gpt-summary{grid-template-columns:repeat(2,minmax(0,1fr))}
  .gpt-toolbar .gpt-end{margin-left:0}
  .gpt-toolbar :is(.el-input,.el-select),.gpt-toolbar :deep(.el-date-editor){flex:1 1 9.5rem}
  :global(.gpt-drawer .el-drawer__body){padding:14px}
}
</style>
