import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { collectDisplayNames, modelLabel } from '../src/utils/modelDisplayNames.js'
import { catalogPriceItems } from '../src/utils/providerPricePresentation.js'

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8')

test('Coze 新价目预填三种百万 Token 单位，单价须确认，已有价目及供应商规则保持原样', () => {
  const key = 'coze-2-2-turbo-261215'
  const meters = ['input_token', 'cache_token', 'output_token']
  const row = { service_type: 'text', price_template: { meters, unit_size: 1000000, provider: 'volcengine' } }
  const empty = { items: [] }
  const draft = catalogPriceItems(row, key, empty)
  assert.deepEqual(draft.map(item => item.meter), meters)
  assert.ok(draft.every(item => item.unit_size === 1000000 && item.unit_price == null && !item.is_free))
  assert.deepEqual(catalogPriceItems(row, key, { ...empty, rules_locked: true }), [])
  const old = { model: key, service_type: 'text', meter: 'input_token', unit_price: 2, conditions_json: { unit_size: 1000 } }
  assert.deepEqual(catalogPriceItems(row, key, { items: [old], rules_locked: true }), [{ ...old, unit_size: 1000 }])
  const legacy = catalogPriceItems({ service_type: 'text' }, 'other-model', empty)
  assert.deepEqual(legacy.map(item => [item.meter, item.unit_size]), [['input_token', 1], ['output_token', 1]])
})

test('方舟连接保留管理凭据查询，允许显式选择 API Key 只读查询版本', async () => {
  const dialog = await read('../src/components/ModelDiscoveryDialog.vue')
  assert.match(dialog, /target\.value\?\.recommended_source \|\| target\.value\?\.source/)
  assert.match(dialog, /v-if="isArkConnection && source === 'volcengine_activations'"[^>]*@click="fetchWithApiKey"/)
  assert.match(dialog, /async function fetchWithApiKey\(\) \{\s*source\.value = 'openai'\s*foundationModel\.value = ''\s*await fetchModels\(\)\s*\}/)
  assert.match(dialog, /needsArkCredential\.value \? \{ credential_config_id: credentialId\.value \} : \{\}/)
  assert.match(dialog, /model\.id} \$\{model\.display_name/)
  assert.doesNotMatch(dialog, /coze-2-2-turbo-261215/, '模型列表不能预置供应商未返回的版本')
  const config = await read('../src/components/AIConfigContent.vue')
  assert.match(config, /watch\(activeTab,[\s\S]*?name === 'catalog'[\s\S]*?catalogPanel\.value\?\.load\(\)/,
    '从连接卡片进入目录时也要刷新导入结果')
})

test('任务工具显示 Coze 的目录名称，提交日期版本，旧 ID 可直接显示', async () => {
  const model = 'coze-2-2-turbo-261215'
  const names = collectDisplayNames([{ model: [model, 'older-model'], display_names: { [model]: 'Coze-2.2-Turbo' } }])
  assert.equal(modelLabel(names, model), 'Coze-2.2-Turbo')
  assert.equal(modelLabel(names, 'older-model'), 'older-model')
  const page = await read('../src/views/ToolWorkbench.vue')
  assert.match(page, /useModelOptions\('text',\s*modelNames,\s*textProviders\)/)
  assert.match(page, /:label="modelLabel\(modelNames, item\)" :value="item"/)
  assert.match(page, /:title="runItem.model".*modelLabel\(modelNames, runItem.model\)/, '历史记录应使用该次运行的模型')
})
