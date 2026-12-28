import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { createRefreshQueue, mergeRefresh } from '../src/utils/projectRefresh.js'

const edit = (from, id = 2) => ({ from, to: from + 1, ids: [id] })
const source = name => readFileSync(new URL('../src/views/' + name + '.vue', import.meta.url), 'utf8').replaceAll('\r\n', '\n')
function view(name, start, end, context) {
  const code = source(name)
  const first = code.indexOf(start)
  const last = code.indexOf(end, first)
  assert.ok(first >= 0 && last > first, 'refresh section in ' + name)
  const body = code.slice(first, last)
  vm.runInNewContext(body, Object.assign(context, { mergeRefresh, structuredClone }))
  return context
}

test('750ms revision bursts merge with a bounded wait and a trailing read', t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  const reads = []
  const queue = createRefreshQueue(change => reads.push(change), { blocked: () => false })
  for (let i = 0; i < 12; i++) {
    queue.push(edit(i, i % 2 + 1))
    t.mock.timers.tick(750)
  }
  t.mock.timers.tick(2500)
  assert.deepEqual(reads.map(r => r.to), [1, 3, 6, 9, 12])
  assert.deepEqual(reads[1].ids, [2, 1])
  queue.reset()
})

test('editing, hidden tabs, full reload precedence and leaving a project', t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  globalThis.document = { hidden: true }
  t.after(() => { delete globalThis.document })
  let typing = true
  const reads = []
  const queue = createRefreshQueue(change => reads.push(change), { blocked: () => typing })
  queue.push(edit(1))
  queue.push(null)
  queue.push(edit(3))
  t.mock.timers.tick(5000)
  globalThis.document.hidden = false
  queue.flush()
  t.mock.timers.tick(500)
  assert.deepEqual(reads, [])
  typing = false
  t.mock.timers.tick(500)
  assert.deepEqual(reads, [null])
  queue.push(edit(4))
  queue.reset()
  t.mock.timers.tick(5000)
  assert.deepEqual(reads, [null])
  assert.equal(mergeRefresh(edit(1), edit(4)), null)
})

test('project editor keeps one summary read, preserves drafts and avoids task/asset fan-out', async () => {
  const counts = { summary: 0, shots: 0, tasks: 0, assets: 0, drafts: 0 }
  const project = revision => ({ id: 1, revision, episodes: [{ id: 3, storyboards: [{ id: 2 }] }] })
  const store = { dramaId: 1, drama: project(1), setDrama(d) { this.drama = d }, setCurrentEpisode() {}, setScriptContent() {} }
  const first = Promise.withResolvers()
  const ctx = view('FilmCreate', 'let pendingProjectRefresh', '/** 将当前剧本内容保存', {
    store, disposed: false, loadVersion: 0, refreshNeeded: false, currentEpisodeId: { value: 3 },
    firstRead: { value: false }, readError: {}, selectedEpisodeId: {}, workflowStage: {},
    dramaAPI: { getStoryboardSummaryProject: async () => ++counts.summary === 1 ? first.promise : project(counts.summary + 2) },
    syncStoryboardStateFromEpisode() { counts.shots++ },
    loadUniversalLibraryAssets() { counts.assets++ }, recoverAndSyncEpisodeTasks() { counts.tasks++ },
    scriptDrafts: { open() { counts.drafts++ } }, backfillDramaStylePromptMetadataIfNeeded() {},
    storyInput: {}, storyStyle: {}, storyType: {}, generationStyle: {}, projectAspectRatio: {}, videoClipDuration: {},
    projectVideoModel: {}, storyboardIncludeNarration: {}, storyboardUniversalOmni: {}, storyboardUseFirstLastFrame: {},
    lastFrameUseFirstLayoutLock: {}, scriptTitle: {}, resolveEpisode: list => list[0],
    isTransient: () => false, ElMessage: { error(message) { throw Error(message) } },
  })
  const reading = ctx.refreshProject(edit(1))
  await ctx.refreshProject(edit(2))
  await ctx.refreshProject(edit(3))
  assert.equal(counts.summary, 1)
  first.resolve(project(2))
  await reading
  assert.equal(store.drama.revision, 4)
  assert.deepEqual(counts, { summary: 2, shots: 2, tasks: 0, assets: 0, drafts: 0 })
  // A summary can already include the next edit, before its socket frame.
  await ctx.refreshProject(edit(4))
  assert.equal(store.drama.revision, 5)
  ctx.dramaAPI.getStoryboardSummaryProject = async () => { counts.summary++; return project(8) }
  await ctx.refreshProject(edit(5))
  assert.equal(store.drama.revision, 8)
  await ctx.refreshProject({ from: 6, to: 8, ids: [2] })
  assert.deepEqual(counts, { summary: 4, shots: 5, tasks: 0, assets: 0, drafts: 0 })
  // An unknown change after the hint must still refresh all resources.
  await ctx.refreshProject(null)
  assert.deepEqual(counts, { summary: 5, shots: 6, tasks: 1, assets: 1, drafts: 1 })
})

test('workbench skips unrelated shots, fetches missing assets and retains full changes during a save', async () => {
  let reads = 0, pools = 0
  const remote = { id: 2, assets: [], prompt_document: { refs: [] } }
  const ctx = view('FreeCreate', 'async function refreshCollaboration(', 'async function ensureProjectResourceAssets(', {
    isProjectMode: { value: true }, reproductionMode: {}, workspaceReady: { value: true },
    shotSavesPending: 0, collaborationRefreshPending: undefined, collaborationRefresh: null,
    pollLifecycleStopped: false, activeShotId: { value: 2 }, activeShotEditBaseline: structuredClone(remote),
    storyboardsAPI: { getForWorkbench: async () => { reads++; return structuredClone(remote) } },
    loadProjectScopedAssets: async () => { pools++; return { items: [{ id: 12 }] } },
    assets: { value: [] }, shots: { value: [{ id: 2 }] }, chosenAssets: { value: [] }, selectedOrder: {},
    equalProjectValue: () => true, projectShot: row => row, promptDocument: {}, prompt: {},
    setPromptReferences() {}, applyingRemoteInputs: false, nextTick: async () => {},
    ElMessage: { error(message) { throw Error(message) } },
  })
  await ctx.refreshCollaboration(edit(1, 3))
  assert.equal(reads, 0)
  await ctx.refreshCollaboration(edit(2))
  assert.equal(reads, 1)
  assert.equal(pools, 0)
  remote.assets.push({ asset_id: 12 })
  await ctx.refreshCollaboration(edit(3))
  await ctx.refreshCollaboration(edit(4))
  assert.equal(pools, 1)
  ctx.shotSavesPending = 1
  await ctx.refreshCollaboration(null)
  await ctx.refreshCollaboration(edit(6, 3))
  assert.equal(pools, 1)
  ctx.shotSavesPending = 0
  await ctx.drainCollaboration()
  assert.equal(pools, 2)
  const pending = Promise.withResolvers()
  let attempts = 0
  ctx.storyboardsAPI.getForWorkbench = async () => ++attempts === 1 ? pending.promise : { ...remote, title: 'last' }
  const slow = ctx.refreshCollaboration(edit(7))
  const later = ctx.refreshCollaboration(edit(8))
  pending.resolve({ ...remote, title: 'first' })
  await Promise.all([slow, later])
  assert.equal(attempts, 2)
  assert.equal(ctx.shots.value[0].title, 'last')
  assert.equal(pools, 2)
})
