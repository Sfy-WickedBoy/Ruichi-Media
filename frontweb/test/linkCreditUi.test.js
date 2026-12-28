import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { linkCreditProvider, linkCreditSites, listPricePoints, listPriceYuan, gptPriceBookMatches } from '../src/constants/linkCredit.js'
import { collectDisplayNames, modelLabel, modelProviders } from '../src/utils/modelDisplayNames.js'
import { imageToolModels } from '../src/utils/toolMediaModels.js'
import { catalogPriceItems } from '../src/utils/providerPricePresentation.js'

const read = path => readFile(new URL('../src/' + path, import.meta.url), 'utf8')

test('LinkCredit 连接只显示两个站点，换站清空输入，默认供应商保持不变', async () => {
  assert.equal(linkCreditProvider.id, 'linkcredit')
  assert.deepEqual(linkCreditSites.map(site => site.url),
    ['https://api.linkcretech.com/v1', 'https://api-us.linkcretech.com/v1'])
  for (const name of ['ProviderConnections', 'AIConfigContent']) {
    const source = await read('components/' + name + '.vue')
    assert.match(source, /v-for="site in linkCreditSites"/)
    assert.match(source, /aria-label="LinkCredit 站点" @change="form.api_key = ''"/)
    assert.doesNotMatch(source, /fetch\(|lc_[0-9a-f]{16}/)
  }
  const connections = await read('components/ProviderConnections.vue')
  assert.match(connections, /provider: 'volcengine', base_url: fallback/)
  const discovery = await read('components/ModelDiscoveryDialog.vue')
  assert.match(discovery, /source\.value !== 'linkcredit_models'/)
  assert.match(discovery, /if \(isLinkCredit\.value\) return \{ linkcredit_models:/)
  assert.match(discovery, /model\.capabilities\?\.input_modalities\?\.includes\('image'\)/)
})

test('LinkCredit 使用服务端目录名称，提交和历史回退保留 Engine ID', async () => {
  const id = 'Engine-2-11'
  const names = collectDisplayNames([{ model: [id], display_names: { [id]: 'GPT Image 2' } }])
  assert.equal(modelLabel(names, id), 'GPT Image 2')
  assert.equal(modelLabel({}, id), id)
  const [choice] = imageToolModels([{ provider: 'linkcredit', model: [id], display_names: { [id]: 'GPT Image 2' } }])
  assert.equal(choice.display_name, 'GPT Image 2')
  assert.equal(choice.model, id)
  assert.equal(choice.provider, 'linkcredit')
  const tool = await read('views/ToolMediaGeneration.vue')
  assert.match(tool, /useSelectableModels\('image', imageToolModels\)/)
  assert.match(tool, /:label="item.display_name" :value="item.model"/)
  assert.doesNotMatch(tool, /Engine-2-11/)
  for (const name of ['FilmCreate', 'CreativeBoard']) {
    const view = await read('views/' + name + '.vue')
    assert.match(view, /useModelOptions\('image', \w+(?:, imageProviders)?\)/)
    assert.match(view, /modelLabel\(/)
    assert.doesNotMatch(view, /Engine-2-11/)
  }
  const draft = await read('components/creativeBoard/CreativeDraftNode.vue')
  assert.match(draft, /:value="model".*imageModelLabel\?\.\(model\) \|\| model/)
})

test('LinkCredit 图片和文本按百万 Token 预填，保留旧价且不假设新单价', () => {
  for (const [type, id, meters, size] of [
    ['image', 'Engine-2-11', ['input_token', 'input_image_token', 'cache_token', 'output_token'], 1000000],
    ['image', 'Engine-2-11', ['image'], 1],
    ['text', 'Engine-9-1', ['input_token', 'cache_token', 'output_token'], 1000000],
  ]) {
    const row = { service_type: type, price_template: { provider: 'linkcredit', meters, unit_size: size } }
    const draft = catalogPriceItems(row, id, { items: [] })
    assert.deepEqual(draft.map(item => item.meter), meters)
    assert.ok(draft.every(item => item.unit_size === size && item.unit_price == null && !item.is_free))
    const old = { service_type: type, model: id, meter: meters[0], conditions_json: { unit_size: 10 }, unit_price: 3 }
    assert.deepEqual(catalogPriceItems(row, id, { items: [old] }), [{ ...old, unit_size: 10 }])
  }
})

test('GPT 刊例价按平台比例精确换算，拒绝多余小数和不合规输入', () => {
  for (const [yuan, points] of [['0.000001', 0.0001], ['1.35', 135], ['1000', 100000], ['0',0], ['99999.999999', 9999999.9999]]) {
    assert.equal(listPricePoints(yuan), points)
    assert.equal(listPriceYuan(points), yuan)
  }
  for (const invalid of ['', undefined, '-1', '0.1234567', '1e6', 'N/A', '1,000']) assert.equal(listPricePoints(invalid), null)
  assert.equal(listPriceYuan(null), '')
})

test('GPT 草稿仅选择独立价目或已含此模型的历史价目', () => {
  const row = { service_type:'image', connections:[{ billing_key:'gpt-image' }] }
  const items = [{ service_type:'image',model:'gpt-image' }]
  assert.equal(gptPriceBookMatches({ provider:'linkcredit',items:[] },row),true)
  assert.equal(gptPriceBookMatches({ provider:'volcengine',items },row),false)
  assert.equal(gptPriceBookMatches({ items },row),true)
  assert.equal(gptPriceBookMatches({ items:[] },row),false)
})

test('GPT 额度沿用成员和个人账户入口，成本操作仅管理员可见', async () => {
  const admin = await read('views/AdminConsole.vue')
  const self = await read('views/AccountCenter.vue')
  const panel = await read('components/GptBillingPanel.vue')
  assert.match(admin, /<GptBillingPanel [^>]*admin/)
  assert.match(self, /<GptBillingPanel /)
  assert.doesNotMatch(self, /<GptBillingPanel [^>]*admin/)
  assert.match(panel, /props.admin \? gptAPI.usage : gptAPI.mine/)
  assert.match(panel, /Asia\/Shanghai/)
  assert.match(panel, /v-if="admin"[\s\S]+confirmCost\(row\)/)
})

test('工具箱余额跟随实际优先级，重名和停用的模型不会把普通额度标成 GPT', async () => {
  const map = modelProviders([
    { provider:'linkcredit', is_active:false, model:['off'] },
    { provider:'fixture', model:['plain','same'] },
    { provider:'linkcredit', model:['same','text','image'] },
  ])
  assert.equal(map.has('off'),false)
  assert.equal(map.get(''),'fixture')
  assert.equal(map.get('same'),'fixture')
  assert.equal(map.get('text'),'linkcredit')
  assert.equal(modelProviders([{provider:'linkcredit', model:'image'}]).get(''),'linkcredit')
  const tool = await read('views/ToolMediaGeneration.vue')
  assert.match(tool, /selectedImageModel\.value\?\.provider === 'linkcredit'/)
  assert.match(tool, /model: selectedImageModel\.value\?\.model/)
  assert.match(tool, /<AccountBalanceBadge :gpt="isGptImage"/)
  assert.match(tool, /isGptImage\.value \? \[\] : reference\.value\.split/)
  assert.doesNotMatch(tool, /watch\(model,\s*clearReferences|<ToolAssetSelector[^>]*:key="model"/)
  assert.match(tool, /await request\.post\(path\)[\s\S]+referencePicker\.value\?\.refresh\(\)/)
  assert.match(await read('components/ToolAssetSelector.vue'), /defineExpose\(\{ refresh: load \}\)/)
  assert.match(await read('components/AccountBalanceBadge.vue'), /props.gpt \? account.value\?\.gpt : account.value/)
})

test('一次性 GPT 试用在停用期间不展示为可用余额，启用须单独确认范围', async () => {
  const { trialLabel } = await import('../src/utils/billingPresentation.js')
  const grant = { credits: 250, available: 0, status: 'paused' }
  assert.equal(trialLabel(grant), '一次性试用 250 分 · 暂未开启')
  assert.equal(trialLabel({ ...grant, status:'active', available:124.6 }), '一次性试用 250 分 · 可用 124.6 分')
  assert.equal(trialLabel({ ...grant, status:'stopped' }), '一次性试用 250 分 · 已结束')
  const form = await read('components/ProviderConnections.vue')
  assert.match(form, /needsTrialConfirm && !form\.confirm_trial_cap/)
  assert.match(form, /form\.confirm_trial_cap = false/)
  assert.match(form, /:disabled="!!trial\?\.stopped"/)
  assert.match(form, /!row\.trial \|\| row\.is_active/)
  assert.match(await read('components/GptBillingPanel.vue'), /@click="toggleTrial"/)
  for (const view of ['components/GptBillingPanel.vue','views/AccountCenter.vue']) {
    const markup = await read(view)
    assert.match(markup,/trialLabel\(grant\)/)
  }
})
