import test from 'node:test'
import assert from 'node:assert/strict'
import { browserModuleUrl, moduleSourceUrl } from './helpers/browserModule.js'

const apis = moduleSourceUrl([
  'export const imagesAPI = {}, videosAPI = {}, omniVideoAPI = {}',
  'export const storyboardOmniAssetIds = board => board.assets || []',
].join('\n'))
const { imagesAPI, videosAPI, omniVideoAPI } = await import(apis)
const { useCanvasStoryboardMedia } = await import(await browserModuleUrl(
  new URL('../src/composables/useCanvasStoryboardMedia.js', import.meta.url),
  { vue: import.meta.resolve('vue'), '@/api/images': apis, '@/api/videos': apis, '@/api/omniVideo': apis, '@/utils/storyboardMedia': apis,
    '@/utils/networkPolicy': new URL('../src/utils/networkPolicy.js', import.meta.url).href },
))

test('long episodes limit concurrency, deduplicate shots and retain each successful half of a media read', async () => {
  const media = useCanvasStoryboardMedia()
  let pending = 0
  let peak = 0
  const calls = []
  const read = kind => async ({ storyboard_id: id }, options) => {
    assert.equal(options.timeout, 15000)
    assert.equal(options.signal.aborted, false)
    calls.push([kind, id])
    peak = Math.max(peak, ++pending)
    await new Promise(resolve => setImmediate(resolve))
    pending--
    if ((kind === 'image' && id === 2) || (kind === 'video' && id === 1)) throw Error('simulated timeout')
    return { items: [{ id, kind }] }
  }
  imagesAPI.list = read('image')
  videosAPI.list = read('video')
  const storyboards = Array.from({ length: 28 }, (_, i) => ({ id: i + 1 }))
  await media.loadForDrama({ episodes: [
    { id: 1, storyboards: [...storyboards, { id: '1' }, null] },
    { id: 2, storyboards: [{ id: 59 }] },
  ] }, 1)
  assert.equal(peak, 8)
  assert.equal(calls.length, 56)
  assert.equal(media.imagesBySbId.value[1][0].kind, 'image')
  assert.equal(media.videosBySbId.value[2][0].kind, 'video')
  assert.equal(media.imagesBySbId.value[59], undefined)
  assert.equal(media.mediaLoading.value, false)
  assert.equal(media.mediaIncomplete.value, true)
  imagesAPI.list = async () => { throw new Error('gateway unavailable') }
  videosAPI.list = async () => ({ items: [] })
  assert.equal(await media.loadForStoryboards([{ id: 1 }]), false)
  assert.equal(media.imagesBySbId.value[1][0].kind, 'image')
  assert.equal(await media.loadForStoryboards([{ id: 1 }], { includeImages: false }), true)
  assert.equal(media.imagesBySbId.value[1][0].kind, 'image')
})

test('switching episodes cancels both media and asset reads and discards late results', async () => {
  const media = useCanvasStoryboardMedia()
  const stale = Promise.withResolvers()
  const signals = []
  const assets = []
  imagesAPI.list = videosAPI.list = ({ storyboard_id: id }, { signal }) => {
    signals.push(signal)
    return id === 1 ? stale.promise : Promise.resolve({ items: [{ id }] })
  }
  omniVideoAPI.getAsset = (id, { signal }) => {
    signals.push(signal)
    assets.push(id)
    return stale.promise
  }
  const previous = media.loadForStoryboards([
    { id: 1, creation_mode: 'universal', assets: [11, 12, 13, 14, 15, 11] },
  ])
  assert.equal(media.mediaLoading.value, true)
  assert.deepEqual(assets, [11, 12, 13, 14])
  const earlier = [...signals]
  await media.loadForStoryboards([{ id: 2 }])
  assert.ok(earlier.every(signal => signal.aborted))
  stale.resolve({ id: 18, items: [{ id: 18 }] })
  await previous
  assert.equal(media.imagesBySbId.value[1], undefined)
  assert.equal(media.videosBySbId.value[2][0].id, 2)
  assert.deepEqual(assets, [11, 12, 13, 14])
  assert.deepEqual(media.universalAssets.value, [])
  assert.equal(media.mediaLoading.value, false)
  await media.loadForStoryboards([])
  assert.deepEqual(media.imagesBySbId.value, {})
  assert.deepEqual(media.videosBySbId.value, {})
})

test('canvas loads only explicitly referenced assets and tolerates a missing one', async () => {
  const media = useCanvasStoryboardMedia()
  const calls = []
  imagesAPI.list = videosAPI.list = async () => ({ items: [] })
  omniVideoAPI.getAsset = async id => {
    calls.push(id)
    if (id === 2) throw new Error('missing')
    return { id }
  }
  await media.loadForStoryboards([
    { id: 8, creation_mode: 'universal', assets: [1, 2, 3] },
    { id: 9, creation_mode: 'universal', assets: [2, 4, 5] },
  ])
  assert.deepEqual(calls, [1, 2, 3, 4, 5])
  assert.deepEqual(media.universalAssets.value.map(item => item.id), [1, 3, 4, 5])
})

test('universal assets survive transient failures but never a permission loss or a removed reference', async () => {
  const media = useCanvasStoryboardMedia()
  const board = assets => [{ id: 7, creation_mode: 'universal', assets }]
  imagesAPI.list = videosAPI.list = async () => ({ items: [] })
  omniVideoAPI.getAsset = async id => ({ id })
  assert.equal(await media.loadForStoryboards(board([1, 2, 3])), true)
  omniVideoAPI.getAsset = async id => { throw { response: { status: id === 2 ? 502 : 403 } } }
  assert.equal(await media.loadForStoryboards(board([1, 2])), false)
  assert.deepEqual(media.universalAssets.value.map(item => item.id), [2])
  omniVideoAPI.getAsset = async id => ({ id })
  assert.equal(await media.loadForStoryboards(board([2])), true)
  assert.equal(media.mediaIncomplete.value, false)
})
