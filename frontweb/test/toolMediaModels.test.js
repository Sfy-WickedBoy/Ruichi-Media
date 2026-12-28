import test from 'node:test'
import assert from 'node:assert/strict'
import { imageToolModels, preferredMediaModels, selectedMediaOption } from '../src/utils/toolMediaModels.js'
import { getDefaultCapabilityModel } from '../src/utils/modelSelection.js'

test('分镜按可用型号回显，已保存的直连 ID 和规格保持不变', () => {
  const saved = { model: 'doubao-seedance-2-5-260628', provider: 'volcengine', limits: { resolutions: ['4k'] } }
  const relay = { model: 'doubao-seedance-2.5', provider: 'richbest', limits: { resolutions: ['720p'] } }
  const wan = { model: 'happywan-prime' }
  const choices = preferredMediaModels([saved, relay, wan])
  assert.equal(selectedMediaOption(choices, saved), relay.model)
  assert.equal(selectedMediaOption(choices, relay), relay.model)
  assert.equal(selectedMediaOption(choices, wan), wan.model)
  assert.equal(selectedMediaOption(choices, null), '')
  assert.equal(selectedMediaOption(choices, { model: 'unavailable' }), '')
  assert.equal(saved.model, 'doubao-seedance-2-5-260628')
  assert.deepEqual(saved.limits.resolutions, ['4k'])
  assert.deepEqual(choices[0].limits.resolutions, ['720p'])
})

test('单图按型号合并中转和直连，保留 Flash 的实际调用 ID', () => {
  const direct = {
    provider: 'volcengine', is_default: true, default_model: 'doubao-seedream-5-0-pro-260628',
    model: ['doubao-seedream-4-0-250828', 'doubao-seedream-5-0-pro-260628', 'doubao-seedream-5-0-flash-260915'],
  }
  const proxy = {
    provider: 'richbest', model: ['doubao-seedream-4.0', 'doubao-seedream-5.0-pro'],
    display_names: { 'doubao-seedream-5.0-pro': 'Seedream 5.0 Pro · Star Proxy' },
  }
  for (const configs of [[direct, proxy], [proxy, direct]]) {
    const choices = imageToolModels(configs)
    assert.deepEqual(choices.map(item => item.display_name), ['Seedream 4.0', 'Seedream 5.0 Pro', 'Seedream 5.0 Flash'])
    assert.deepEqual(choices.map(item => item.model), [...proxy.model, direct.model[2]])
    assert.equal(choices.find(item => item.is_default).model, proxy.model[1])
  }
})

test('渠道和日期只从选项名称移除，Dreamina 与 Doubao 同型号合并', () => {
  const choices = preferredMediaModels([
    { model: 'doubao-seedance-2-0-fast-260128' },
    { provider: 'richbest', model: 'dreamina-seedance-2.0-fast', display_name: 'Seedance 2.0 Fast-260128（Star-Proxy）' },
    { model: 'happywan-prime', display_name: 'happywan-prime · Star Proxy' },
  ])
  assert.deepEqual(choices.map(item => item.display_name), ['Seedance 2.0 Fast', 'happywan-prime'])
  assert.equal(choices[0].model, 'dreamina-seedance-2.0-fast')
})

test('单视频默认型号使用中转的 ID 和规格，独有型号仍可选', () => {
  const direct = { provider: 'volcengine', model: 'doubao-seedance-2-5-260628', is_default: true, limits: { resolutions: ['4k'] } }
  const proxy = { provider: 'richbest', model: 'doubao-seedance-2.5', limits: { resolutions: ['720p'] } }
  const extras = ['doubao-seedance-2-5-flash-261115', 'doubao-seedance-2-6-flash-261215', 'doubao-seedance-2-6', 'happywan', 'happywan-prime']
  for (const pair of [[direct, proxy], [proxy, direct]]) {
    const choices = preferredMediaModels([...pair, ...extras.map(model => ({ model })), { model: 'happywan' }])
    assert.equal(getDefaultCapabilityModel(choices), proxy.model)
    assert.deepEqual(choices[0].limits, proxy.limits)
    assert.deepEqual(choices.map(item => item.display_name), ['Seedance 2.5', 'Seedance 2.5 Flash', 'Seedance 2.6 Flash', 'Seedance 2.6', 'happywan', 'happywan-prime'])
    assert.deepEqual(choices.slice(1).map(item => item.model), extras)
  }
  assert.equal(proxy.is_default, undefined)
})

test('未开放的中转不挤掉直连，保留不同版本和目录名', () => {
  const choices = preferredMediaModels([
    { provider: 'richbest', model: 'doubao-seedance-2.0', is_active: false },
    { model: 'doubao-seedance-2-0-260128', display_name: 'Seedance 2.0-260128' },
    { model: 'doubao-seedance-2-0-mini-260615' },
    { model: 'doubao-seedance-2-0-fast-260128' },
  ])
  assert.equal(choices[0].model, 'doubao-seedance-2-0-260128')
  assert.deepEqual(choices.map(item => item.display_name), ['Seedance 2.0', 'Seedance 2.0 Mini', 'Seedance 2.0 Fast'])
})

test('清空选项后沿用首个可用连接的默认型号及其额度类型', () => {
  const choices = imageToolModels([
    { provider: 'richbest', is_active: false, model: 'off' },
    { provider: 'linkcredit', model: ['other', 'Engine-2-11'], default_model: 'Engine-2-11' },
    { provider: 'volcengine', model: 'doubao-seedream-4-0-250828' },
  ])
  assert.equal(choices.length, 3)
  assert.equal(choices.find(item => item.is_default).model, 'Engine-2-11')
  assert.equal(choices.find(item => item.is_default).provider, 'linkcredit')
})
