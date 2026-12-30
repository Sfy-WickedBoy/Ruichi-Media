import test from 'node:test'
import { preferredMediaModels } from '../src/utils/toolMediaModels.js'
import assert from 'node:assert/strict'
import { isSeedanceOmniReferenceModel, materialLimits, materialRoutingPreview, referenceImageNotice } from '../src/utils/mediaRoutingPreview.js'

test('参考图提示跟随模型能力、实际文件大小和多图预算，不影响原素材', () => {
  const MB = 1024 ** 2
  const model = { limits: { reference_image_optimization: { max_bytes: 30 * MB, max_side: 6000, request_bytes: 64 * MB } } }
  const image = Object.freeze({ type: 'image', file_size: 45.2 * MB })
  const small = { ...image, file_size: 29 * MB }
  assert.equal(referenceImageNotice([image], {}), '')
  assert.equal(referenceImageNotice([small], model), '')
  assert.equal(referenceImageNotice([{ ...image, send_to_model: false }], model), '')
  assert.match(referenceImageNotice([image], model), /45.2 MB.*原图保持不变/)
  assert.match(referenceImageNotice([{ ...image, file_size: 30 * MB }], model), /30.0 MB/)
  assert.match(referenceImageNotice([small, small], model), /合计/)
  assert.match(referenceImageNotice([{ ...small, width: 7200, height: 4000 }], model), /等比缩小/)
})

test('合并同名模型后，参考图提示只使用当前渠道的限制，已认证素材不提示', () => {
  const MB = 1024 ** 2
  const limits = { reference_image_optimization: { max_bytes: 30 * MB, max_side: 6000, request_bytes: 64 * MB } }
  const native = { model: 'doubao-seedance-2-6-261215', provider: 'volcengine', limits }
  const relay = { model: 'doubao-seedance-2.6', provider: 'richbest', limits: {} }
  const image = { type: 'image', file_size: 32 * MB }
  const [option] = preferredMediaModels([native, relay])
  assert.equal(option.model, relay.model)
  assert.equal(referenceImageNotice([image], option), '')
  assert.match(referenceImageNotice([image], native), /32.0 MB/)
  assert.equal(referenceImageNotice([{ ...image, seedance2_asset: { status: 'active' } }], native), '')
})

const seedanceImageFallback = {
  supports: { image_reference: { max: 30 }, video_reference: false, audio_reference: true },
  limits: { total_reference: { max: 50 }, image_reference: { max: 30 }, video_reference: { max: 10 }, audio_reference: { max: 10 } },
}

test('unsupported source video is shown as keyframes and is excluded from video billing input', () => {
  const preview = materialRoutingPreview([
    { alias: '视频807', type: 'video', usage: 'motion' },
    { alias: '图片668', type: 'image', usage: 'reference' },
    { alias: '图片670', type: 'image', usage: 'reference' },
    { alias: '图片672', type: 'image', usage: 'reference' },
  ], seedanceImageFallback)

  assert.deepEqual(preview.selected, { total: 4, image: 3, video: 1, audio: 0 })
  assert.deepEqual(preview.sent, { total: 6, image: 6, video: 0, audio: 0 })
  assert.equal(preview.preprocessedVideos, 1)
  assert.equal(preview.entries[0].strategy, 'keyframe_or_post')
  assert.match(preview.entries[0].label, /平台降级：预计提取 3 张关键帧/)
})

test('Seedance 2.0 and 2.5 are identified as full-modal model families', () => {
  assert.equal(isSeedanceOmniReferenceModel('doubao-seedance-2-0-260128'), true)
  assert.equal(isSeedanceOmniReferenceModel('doubao-seedance-2-5-260628'), true)
  for (const name of ['doubao-seedance-2-6-261215', 'doubao-seedance-2-6-flash-261215', 'doubao-seedance-2.6', 'doubao-seedance-2.6-flash']) assert.equal(isSeedanceOmniReferenceModel(name), true)
  assert.equal(isSeedanceOmniReferenceModel('doubao-seedance-1-5-pro-251215'), false)
})

test('native video capability keeps the source video in the provider request', () => {
  const preview = materialRoutingPreview(
    [{ alias: '动作参考', type: 'video', usage: 'motion' }],
    { supports: { image_reference: { max: 9 }, video_reference: true }, limits: {} },
  )
  assert.deepEqual(preview.sent, { total: 1, image: 0, video: 1, audio: 0 })
  assert.equal(preview.preprocessedVideos, 0)
  assert.equal(preview.entries[0].strategy, 'native')
})

test('material preview exposes backend-compatible per-type selection limits', () => {
  assert.deepEqual(materialLimits(null), { total: 15, image: 9, video: 3, audio: 3 })
  const preview = materialRoutingPreview([
    { type: 'video' }, { type: 'video' }, { type: 'video' }, { type: 'video' },
  ], null)
  assert.equal(preview.withinLimits, false)
  assert.deepEqual(preview.exceeded, ['video'])
})
