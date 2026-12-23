<template>
  <button v-if="visible" class="account-balance" type="button" :title="balanceUnavailable ? '余额更新失败，点击打开账户中心' : '打开账户中心'" @click="openAccount">
    <span v-if="gpt" class="gpt-unit">GPT 积分</span>
    <span v-else>{{ account?.account_scope === 'organization' ? '共享额度' : '可用余额' }}</span>
    <strong>{{ displayCredits }}{{ balanceUnavailable && account ? ' · 待更新' : '' }}</strong>
    <small v-if="frozen > 0">冻结 {{ frozen }}</small>
  </button>
</template>

<script setup>
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { accountAPI } from '@/api/account'
import { readSessionToken } from '@/utils/authUser'

const props = defineProps({ gpt: Boolean })
const route = useRoute()
const router = useRouter()
const account = ref(null)
const hasSession = ref(Boolean(readSessionToken()))
const balanceUnavailable = ref(false)
let refreshTimer = null
let refreshRequest
let refreshQueued = false
let accountSession = ''

const visible = computed(() => !route.meta.public && hasSession.value)
const payer = computed(() => props.gpt ? account.value?.gpt : account.value)
const available = computed(() => Number(payer.value?.available ?? payer.value?.balance ?? 0))
const frozen = computed(() => Number(payer.value?.frozen ?? 0))
const displayCredits = computed(() => account.value && Number.isFinite(available.value) ? available.value.toLocaleString('zh-CN', { maximumFractionDigits: 4 }) : '—')

function openAccount() {
  if (route.path === '/account') return
  router.push({ path: '/account', query: { return_to: route.fullPath } })
}

async function refreshBalance() {
  const session = readSessionToken()
  hasSession.value = Boolean(session)
  if (session !== accountSession) {
    accountSession = session
    refreshRequest?.abort()
    refreshRequest = undefined
    refreshQueued = false
    account.value = null
    balanceUnavailable.value = false
  }
  if (!session || refreshRequest) return

  const controller = new AbortController()
  refreshRequest = controller
  try {
    const result = await accountAPI.me({ timeout: 6000, signal: controller.signal, errorHandledLocally: true })
    if (refreshRequest === controller && readSessionToken() === session) {
      account.value = result
      balanceUnavailable.value = false
    }
  } catch (_) {
    if (refreshRequest === controller && readSessionToken() === session) balanceUnavailable.value = true
  } finally {
    if (refreshRequest === controller) {
      refreshRequest = undefined
      if (refreshQueued) {
        refreshQueued = false
        void refreshBalance()
      }
    }
  }
}

function onBalanceChanged() {
  if (refreshRequest) refreshQueued = true
  else void refreshBalance()
}

watch(() => route.path, refreshBalance)

onMounted(() => {
  refreshBalance()
  refreshTimer = window.setInterval(refreshBalance, 30000)
  window.addEventListener('focus', refreshBalance)
  window.addEventListener('lmd:network-restored', onBalanceChanged)
  window.addEventListener('lmd:balance-changed', onBalanceChanged)
})

onUnmounted(() => {
  refreshRequest?.abort()
  refreshRequest = undefined
  window.clearInterval(refreshTimer)
  window.removeEventListener('focus', refreshBalance)
  window.removeEventListener('lmd:network-restored', onBalanceChanged)
  window.removeEventListener('lmd:balance-changed', onBalanceChanged)
})
</script>

<style scoped>
.account-balance { display:inline-flex; flex:0 0 auto; align-items:baseline; gap:7px; min-height:34px; padding:6px 11px; border:1px solid var(--border-color); border-radius:9px; background:var(--bg-card); color:var(--text-primary); box-shadow:0 4px 12px rgba(0,0,0,.12); cursor:pointer; font:inherit; white-space:nowrap; }
.account-balance:hover { border-color:var(--primary-color); }
.account-balance span,.account-balance small { color:var(--text-muted); font-size:12px; white-space:nowrap; }
.account-balance strong { color:var(--primary-color); font-size:15px; font-variant-numeric:tabular-nums; white-space:nowrap; }
@media (max-width: 720px) {
  .account-balance span:not(.gpt-unit),.account-balance small { display:none; }
  .account-balance:has(.gpt-unit) { flex-wrap:wrap;gap:3px 6px;justify-content:center;max-width:45vw; }
  .account-balance:has(.gpt-unit) strong { font-size:13px;white-space:normal;overflow-wrap:anywhere; }
}
</style>
