import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

import { createShotSaveQueue, mergeSavedShot } from '../src/utils/shotSaveCoordinator.js'

const freeCreateSource = readFileSync(new URL('../src/views/FreeCreate.vue', import.meta.url), 'utf8')

test('concurrent reads of one shot share a request and failed reads can be retried', async () => {
  let session = 'first'
  const context = vm.createContext({ localStorage: { getItem: () => session } })
  const source = readFileSync(new URL('../src/api/sharePendingRead.js', import.meta.url), 'utf8')
  vm.runInContext(source.replace('export function', 'function'), context)
  const pending = []
  const readShot = context.sharePendingRead(id => new Promise((resolve, reject) => pending.push({ id, resolve, reject })))
  const first = readShot(42)
  assert.equal(readShot('42'), first)
  session = 'second'
  const second = readShot(42)
  assert.notEqual(second, first)
  assert.equal(pending.length, 2)
  pending[0].resolve('first session')
  pending[1].reject(new Error('read failed'))
  assert.equal(await first, 'first session')
  await assert.rejects(second, /read failed/)
  const retry = readShot(42)
  assert.equal(pending.length, 3)
  pending[2].resolve('retried')
  assert.equal(await retry, 'retried')
})

test('a browser that blocks storage still reads details without sharing them across identities', async () => {
  const context = vm.createContext({ localStorage: { getItem() { throw new Error('blocked') } } })
  const source = readFileSync(new URL('../src/api/sharePendingRead.js', import.meta.url), 'utf8')
  vm.runInContext(source.replace('export function', 'function'), context)
  let calls = 0
  const read = context.sharePendingRead(async id => [id, ++calls])
  assert.deepEqual(await Promise.all([read(3), read(3)]), [[3, 1], [3, 2]])
})

test('shot switching starts background saving and never merges a save into currentShot', () => {
  const selectShot = freeCreateSource.slice(freeCreateSource.indexOf('async function selectShot('), freeCreateSource.indexOf('async function saveStoryboardCharacters('))
  const openShot = freeCreateSource.slice(freeCreateSource.indexOf('async function openShot('), freeCreateSource.indexOf('async function selectShot('))
  assert.match(selectShot, /return openShot\(target, \{ switching: true \}\)/)
  assert.match(openShot, /if \(switching\) \{\s*saveShotInBackground\(\)[\s\S]*?loadShot\(target\)/)
  assert.doesNotMatch(openShot, /await saveCurrentShot/)
  assert.match(freeCreateSource, /mergeSavedShot\(shots\.value, savingShotId,/)
  assert.doesNotMatch(freeCreateSource, /Object\.assign\(currentShot\.value, updated\)/)
  assert.doesNotMatch(freeCreateSource, /Object\.assign\(currentShot\.value, projectShot\(updated\)/)
})

test('switching loads only the requested full shot and ignores a superseded response', async () => {
  const rows = [1, 2, 3].map(id => ({ id, prompt_summary: true }))
  const reads = new Map()
  const loads = []
  const saves = []
  const activeShotId = { value: 1 }
  const context = vm.createContext({
    shots: { value: rows }, activeShotId, openingShotId: { value: null }, playOnSelection: { value: false },
    creating: { value: false }, reproductionMode: { value: null }, isProjectMode: { value: true },
    shotOpenRevision: 0, pollLifecycleStopped: false, queuedDraftSaves: new WeakMap(), shotDrafts: new Map(),
    route: { hash: '#sb-2' }, storyboardTarget: hash => Number(hash.slice(4)),
    displayedGenerationState: [], findShotById: (shots, id) => shots.find(shot => shot.id === id),
    projectShot: detail => detail, saveShotInBackground: () => saves.push(activeShotId.value),
    loadShot: detail => { activeShotId.value = detail.id; loads.push(detail.prompt) },
    storyboardsAPI: { getForWorkbench: id => new Promise(resolve => reads.set(id, resolve)) },
  })
  vm.runInContext(freeCreateSource.slice(freeCreateSource.indexOf('async function openShot('), freeCreateSource.indexOf('async function saveStoryboardCharacters(')), context)
  const earlier = context.selectShot(rows[1])
  context.route.hash = '#sb-3'
  const later = context.selectShot(rows[2])
  assert.equal(activeShotId.value, 1)
  assert.deepEqual([...reads.keys()], [2, 3])
  reads.get(3)({ id: 3, prompt: '最新选中的镜头' })
  assert.equal(await later, true)
  reads.get(2)({ id: 2, prompt: '先选中后返回的镜头' })
  assert.equal(await earlier, false)
  assert.deepEqual(loads, ['最新选中的镜头'])
  assert.deepEqual(saves, [1])
  assert.equal(activeShotId.value, 3)
  context.projectSession = { enabled: true }
  context.assets = { value: [{ id: 10, usage: 'first_frame' }] }
  context.loadProjectScopedAssets = async () => ({ items: [{ id: 10 }, { id: 12 }] })
  context.route.hash = '#sb-2'
  const updated = context.selectShot(rows[1])
  reads.get(2)({ id: 2, prompt: '协作时新增素材', assets: [{ asset_id: 12 }] })
  assert.equal(await updated, true)
  assert.deepEqual(context.assets.value, [{ id: 10, usage: 'first_frame' }, { id: 12 }])
  assert.equal(activeShotId.value, 2)
})

test('a late save response only updates the shot that started the save', () => {
  const shots = [
    { id: 9, title: '镜头 9', video_url: '/nine.mp4' },
    { id: 10, title: '镜头 10', video_url: '/ten.mp4' },
  ]

  const updated = mergeSavedShot(shots, 9, { id: 10, title: '已保存镜头 9', video_url: '' }, { preserveMedia: true })

  assert.equal(updated, shots[0])
  assert.deepEqual(shots.map((shot) => shot.id), [9, 10])
  assert.equal(shots[0].title, '已保存镜头 9')
  assert.equal(shots[0].video_url, '/nine.mp4')
  assert.equal(shots[1].title, '镜头 10')
})

test('saves for the same shot run in request order', async () => {
  const enqueue = createShotSaveQueue()
  const events = []
  let releaseFirst
  const firstGate = new Promise((resolve) => { releaseFirst = resolve })

  const first = enqueue(9, async () => {
    events.push('first:start')
    await firstGate
    events.push('first:end')
  })
  const second = enqueue(9, async () => {
    events.push('second:start')
    events.push('second:end')
  })

  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(events, ['first:start'])
  releaseFirst()
  await Promise.all([first, second])
  assert.deepEqual(events, ['first:start', 'first:end', 'second:start', 'second:end'])
})

test('a failed save does not stop the next save for that shot', async () => {
  const enqueue = createShotSaveQueue()
  await assert.rejects(enqueue(9, async () => { throw new Error('conflict') }), /conflict/)
  await assert.doesNotReject(enqueue(9, async () => 'saved'))
})
