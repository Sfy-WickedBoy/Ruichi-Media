import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { browserModuleUrl, moduleSourceUrl } from './helpers/browserModule.js'
import { backfillDramaStylePromptMetadataIfNeeded as fill, stylePromptMetadataForSave } from '../src/constants/styleOptions.js'
import { captureProjectEdit, projectSnapshot, rememberProjectResponse } from '../src/utils/projectSnapshots.js'

const mock = moduleSourceUrl(`
  export const projectSession = {}, hasPendingProjectText = () => false
  export const state = { token: 'first' }
  export const readSessionToken = () => state.token
  export default { put(...args) { return state.put(...args) } }
`)
const { state } = await import(mock)
const { dramaAPI } = await import(await browserModuleUrl(new URL('../src/api/drama.js', import.meta.url), {
  './sharePendingRead': new URL('../src/api/sharePendingRead.js', import.meta.url).href,
  '@/utils/request': mock, '@/utils/authUser': mock, '@/composables/useProjectCollaboration': mock,
}))

test('opening a legacy project does not await an outline save or read the entire project twice', async () => {
  for (const view of ['FilmCreate', 'DramaDetail']) {
    const code = readFileSync(new URL('../src/views/' + view + '.vue', import.meta.url), 'utf8')
    assert.match(code, /void backfillDramaStylePromptMetadataIfNeeded\(dramaAPI,/)
  }
  const calls = []
  const slow = Promise.withResolvers()
  state.put = async (url, body, options) => {
    calls.push([url, body, options])
    if (options) return slow.promise
  }
  const project = { style: 'cinematic', metadata: {} }
  const pending = fill(dramaAPI, 7, project)
  assert.equal(pending, fill(dramaAPI, '7', project))
  const manual = dramaAPI.saveOutline(7, { style: 'noir' })
  await dramaAPI.saveOutline(7, { summary: '新梗概' })
  await dramaAPI.saveOutline(8, { style: 'realistic' })
  assert.deepEqual(calls, [
    ['/dramas/7/outline', { metadata: stylePromptMetadataForSave('cinematic') }, { timeout: 5000, errorHandledLocally: true }],
    ['/dramas/7/outline', { summary: '新梗概' }, undefined],
    ['/dramas/8/outline', { style: 'realistic' }, undefined],
  ])
  slow.reject(new Error('offline'))
  await manual
  assert.deepEqual(calls[3], ['/dramas/7/outline', { style: 'noir' }, undefined])
  assert.deepEqual(project.metadata, {})
})

test('existing prompts, read-only and shared projects stay protected during background style completion', async () => {
  const calls = []
  const slow = Promise.withResolvers()
  state.put = (...args) => { calls.push(args); return slow.promise }
  for (const extra of [
    { style: '' }, { metadata: { style_prompt_en: 'stored' } },
    { permissions: { can_edit: false } }, { permissions: { collaboration_enabled: true } },
  ]) assert.equal(fill(dramaAPI, 4, { style: 'cinematic', ...extra }), undefined)
  const pending = fill(dramaAPI, 4, { style: 'noir', metadata: { style_prompt_zh: '保留自定画风' } })
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0][1].metadata, { style_prompt_en: stylePromptMetadataForSave('noir').style_prompt_en })
  const write = dramaAPI.saveOutline(4, { metadata: { style_prompt_en: 'user change' } })
  state.token = 'other'
  slow.resolve()
  await pending
  await assert.rejects(write, /登录状态已变更/)
  assert.equal(calls.length, 1)
})

test('bulk shot updates preserve ordered baselines, captured edits, other episodes and partial settings', () => {
  const episode = (id, n) => ({
    id, drama_id: 70, storyboards: Array.from({ length: n }, (_, i) => ({
      id: id * 1000 + i, episode_id: id, position: n - i, title: 'shot ' + i,
    })),
  })
  const a = episode(71, 300)
  const b = episode(72, 2)
  rememberProjectResponse('/dramas/70', { id: 70, revision: 14, episodes: [a, b] })
  const before = captureProjectEdit('episodes', 71).projectBaseline
  const expectedOrder = a.storyboards.map(s => s.id).reverse()
  assert.deepEqual(before.storyboard_order, expectedOrder)
  const settings = a.storyboards.map(row => [row.id, 't', 'v', 12, '720p', '16:9', null, null, {}])
  rememberProjectResponse('/episodes/71/generation-settings', { generation_state: settings })
  assert.deepEqual(projectSnapshot('episodes', 71).storyboard_order, expectedOrder)
  assert.ok(projectSnapshot('episodes', 71).storyboards.every(s => s.duration === 12 && s.__projectRevision === 14))
  assert.equal(before.storyboards[0].duration, undefined)
  assert.equal(projectSnapshot('episodes', 72).storyboards[0].duration, undefined)
  rememberProjectResponse('/storyboards', { items: [
    { id: 71000, title: 'renamed' }, { id: 72000, position: 0 }, { id: 71300, episode_id: 71, position: 301 },
  ] })
  assert.deepEqual(projectSnapshot('episodes', 71).storyboard_order, [...expectedOrder, 71300])
  assert.deepEqual(projectSnapshot('episodes', 72).storyboard_order, [72000, 72001])
  assert.equal(projectSnapshot('episodes', 71).storyboards[0].title, 'renamed')
  assert.equal(projectSnapshot('storyboards', 71000).duration, 12)
  rememberProjectResponse('/episodes/71/storyboards', { storyboards: [{ id: 71001 }, { id: 71002 }] })
  assert.deepEqual(projectSnapshot('episodes', 71).storyboard_order, [71001, 71002])
})
