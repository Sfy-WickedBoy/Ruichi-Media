import test from 'node:test'
import assert from 'node:assert/strict'
import { createPinia } from 'pinia'
import { browserModuleUrl, moduleSourceUrl } from './helpers/browserModule.js'
import { requireCompleted, needsConfirmation, submittedTaskId } from '../src/utils/taskMonitor.js'
import { checkBatchHistory, professionalFramePrompt } from '../src/utils/storyboardGeneration.js'

const api = moduleSourceUrl('export const taskAPI = {}, imagesAPI = {}, videosAPI = {}')
const { taskAPI, imagesAPI, videosAPI } = await import(api)
const moduleUrl = await browserModuleUrl(new URL('../src/stores/generationTaskStore.js', import.meta.url), {
  vue: import.meta.resolve('vue'),
  pinia: import.meta.resolve('pinia'),
  '@/api/task': api,
  '@/api/images': api,
  '@/api/videos': api,
  '@/utils/taskMonitor': new URL('../src/utils/taskMonitor.js', import.meta.url).href,
  '@/utils/authUser': new URL('../src/utils/authUser.js', import.meta.url).href,
})
const { useGenerationTaskStore, GEN_RESOURCE } = await import(moduleUrl)
const meta = { dramaId: 41, episodeId: 11, resourceType: GEN_RESOURCE.CHAR_IMAGE, resourceId: 22 }
const once = { wait: async () => {}, maxAttempts: 1 }

test('a lost status read keeps the original task attached, concurrent retries refresh once', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const store = useGenerationTaskStore(createPinia())
  const reads = []
  let refreshed = 0
  const done = () => { refreshed++ }
  taskAPI.get = async id => {
    reads.push(id)
    if (reads.length === 1) throw { response: { status: 502 } }
    return { status: 'completed', result: '{"image_id":123}' }
  }
  const pending = await store.pollTask('accepted', meta, done, once)
  assert.equal(pending.status, 'timeout')
  assert.throws(() => requireCompleted(pending), needsConfirmation)
  store.releaseSubmitting(meta)
  const [bound] = store.getRunningForEpisode(41, 11)
  assert.equal(bound.taskId, 'accepted')
  assert.equal(bound.queryPending, true)
  assert.equal(refreshed, 0)
  const results = await Promise.all([
    store.attachPollIfNeeded(bound.taskId, meta, done, once),
    store.pollTask(bound.taskId, meta, done, once),
  ])
  assert.deepEqual(reads, ['accepted', 'accepted'])
  assert.equal(refreshed, 1)
  for (const result of results) assert.deepEqual(requireCompleted(result).result, { image_id: 123 })
  assert.equal(store.isRunning(meta), false)
  store.markRunning({ ...meta, taskId: 'next-task' })
  t.mock.timers.tick(9000)
  assert.equal(store.getAllRunningTasks()[0].taskId, 'next-task')
})

test('the first story resumes without an episode and detaching a project pauses only its reads', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const store = useGenerationTaskStore(createPinia())
  const projects = []
  taskAPI.listByResource = async id => {
    projects.push(id)
    return [{ id: 'first', type: 'story_generation', status: 'processing' }]
  }
  let refreshed = 0
  await store.recoverPendingForEpisode({ dramaId: 41, episodeId: null, callbacks: {
    onDramaRefresh: () => { refreshed++ },
  } })
  assert.deepEqual(projects, ['41'])
  const [bound] = store.getRunningForEpisode(41, null)
  assert.equal(bound.taskId, 'first')
  assert.equal(bound.resourceType, GEN_RESOURCE.GENERATE_STORY)
  assert.equal(store.getRunningForEpisode(42, null).length, 0)
  const reading = store.pollTask('first', bound)
  store.detachProject(41)
  assert.equal((await reading).status, 'stopped')
  assert.equal(refreshed, 0)
  assert.equal(store.getRunningForEpisode(41, null)[0].queryPending, true)
  taskAPI.get = async id => ({ status: id === 'first' ? 'completed' : 'failed' })
  await store.reconcileRunningTasks({ dramaId: 41, episodeId: null })
  assert.equal(store.getRunningForEpisode(41, null).length, 0)
})

test('late responses from an old session cannot complete a different account’s task', async t => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  let token = 'first-session'
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => token } })
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'localStorage', original)
    else delete globalThis.localStorage
  })
  const store = useGenerationTaskStore(createPinia())
  const read = Promise.withResolvers()
  const started = Promise.withResolvers()
  let refreshed = 0
  taskAPI.get = () => { started.resolve(); return read.promise }
  const old = store.pollTask('previous', meta, () => { refreshed++ }, once)
  await started.promise
  token = 'next-session'
  store.resetSession()
  assert.equal(store.getAllRunningTasks().length, 0)
  store.markRunning({ ...meta, taskId: 'other' })
  read.resolve({ status: 'completed' })
  assert.equal((await old).status, 'stopped')
  assert.equal(refreshed, 0)
  assert.equal(store.getAllRunningTasks()[0].taskId, 'other')
})

test('unknown acknowledgement, incomplete refresh and business failure take distinct paths', () => {
  for (const ack of [null, {}, { task_id: '' }, 'invalid/id']) {
    assert.throws(() => submittedTaskId(ack), needsConfirmation)
  }
  assert.equal(submittedTaskId({ image_generation: { task_id: 'accepted-42' } }), 'accepted-42')
  assert.throws(() => requireCompleted({ status: 'completed', refreshPending: true }), needsConfirmation)
  for (const status of ['cancelled', 'failed']) {
    assert.throws(() => requireCompleted({ status }), error => error.code === 'TASK_ENDED' && !needsConfirmation(error))
  }
})

test('a prompt for a storyboard and a prop with the same numeric ID recover independently', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const store = useGenerationTaskStore(createPinia())
  imagesAPI.list = videosAPI.list = async () => ({ items: [] })
  taskAPI.listByResource = async () => []
  taskAPI.activeImages = async ids => {
    assert.deepEqual(ids, ['10', '9'])
    return [
      { id: 'prop', resource_id: '10', type: 'prop_image_generation', status: 'pending' },
      { id: 'prompt', resource_id: '10', type: 'frame_prompt_generation', status: 'processing' },
      { id: 'unrelated', resource_id: '9', type: 'prop_image_generation', status: 'processing' },
    ]
  }
  await store.recoverPendingForEpisode({ dramaId: 41, episodeId: 11, storyboards: [{ id: 9 }, { id: 10 }], props: [{ id: 10 }] })
  assert.deepEqual(store.getRunningForEpisode(41, 11).map(t => [t.resourceType, t.taskId]), [
    [GEN_RESOURCE.PROP_IMAGE, 'prop'], [GEN_RESOURCE.SB_FRAME_PROMPT, 'prompt'],
  ])
  store.detachProject(41)
})

test('an interrupted frame prompt cannot start a paid image using fallback text', async () => {
  let paid = 0
  let fallbackCalls = 0
  const options = {
    frameType: 'first', check: () => {}, fallback: () => { fallbackCalls++; return 'fallback' },
    read: async () => ({ frame_prompts: [] }),
    submit: async () => { paid++; return { task_id: 'p1' } },
    poll: async () => ({ status: 'timeout' }),
  }
  await assert.rejects(professionalFramePrompt({ ...options, read: async () => ({}) }), needsConfirmation)
  await assert.rejects(professionalFramePrompt({ ...options, check: () => { throw new Error('switched') } }), /switched/)
  assert.equal(paid, 0)
  await assert.rejects(professionalFramePrompt(options), needsConfirmation)
  assert.equal(paid, 1)
  assert.equal(fallbackCalls, 0)
  assert.equal(await professionalFramePrompt({ ...options, read: async () => ({ frame_prompts: [{ frame_type: 'first', prompt: 'existing' }] }) }), 'existing')
  assert.equal(paid, 1)
})

test('a batch requires known history and no active or unresolved generation for its target shots', () => {
  const boards = [{ id: 91 }]
  const idle = () => false
  assert.throws(() => checkBatchHistory(boards, {}, idle), needsConfirmation)
  assert.throws(() => checkBatchHistory(boards, { 91: [] }, () => true), needsConfirmation)
  for (const status of ['pending', 'processing', 'sd2_waiting', 'upscaling', 'persisting', 'billing_reconciliation']) {
    assert.throws(() => checkBatchHistory(boards, { 91: [{ status }] }, idle), needsConfirmation)
  }
  assert.doesNotThrow(() => checkBatchHistory(boards, { 91: [{ status: 'failed' }] }, idle))
})
