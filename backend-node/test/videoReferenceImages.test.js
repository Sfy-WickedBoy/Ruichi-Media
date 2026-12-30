const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { randomBytes } = require('node:crypto')
const sharp = require('sharp')
const { encodeImage, planImages, SEEDANCE } = require('../src/services/videoReferenceImages')
const { modelLimits } = require('../src/services/videoModelCapabilities')
const { legacyAssets } = require('../src/services/seedanceInputValidation')

test('repeated legacy references each consume payload space in worker order', () => {
  const assets = legacyAssets({ image_url: 'a.png', reference_image_urls: ['b.png', 'a.png', 'a.png'] })
  assert.deepEqual(assets.map(item => item.url), ['b.png', 'a.png', 'a.png'])
})

test('model policies are opt-in and small references do not require a copy', () => {
  for (const model of ['seedance-2-0-mini', 'seedance-2-5', 'seedance-2-5-flash', 'seedance-2-6-flash', 'doubao-seedance-2-6-261215']) {
    assert.deepEqual(modelLimits({}, {}, model).reference_image_optimization, SEEDANCE)
  }
  for (const model of ['doubao-seedance-2.6', 'doubao-seedance-2.6-flash', 'doubao-seedance-2.5-flash']) {
    assert.deepEqual(modelLimits({}, {}, model, { provider: 'richbest' }).reference_image_optimization, SEEDANCE)
  }
  assert.equal(modelLimits({}, {}, 'kling-v3').reference_image_optimization, undefined)
  const asset = { type: 'image', file_size: SEEDANCE.max_bytes - 1, width: 3840, height: 2160 }
  const entry = { asset, filename: 'untouched.png', url: 'untouched.png', inline: true }
  assert.equal(planImages([entry], 'prompt', SEEDANCE), null)
  assert.equal(planImages([entry, { ...entry, url: 'asset://certified', inline: false }], '', SEEDANCE), null)
  assert.throws(() => planImages(Array(4).fill({ asset: { type: 'audio', file_size: 15 * 1024 ** 2 }, inline: true, url: 'a.wav' }), '', SEEDANCE), /64 MB/)
})

test('reduce quality before resizing, retain aspect ratio and respect minimum dimensions', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'reference-quality-'))
  const file = path.join(root, 'noisy.png')
  t.after(() => { fs.rmSync(file, { force: true }); fs.rmdirSync(root) })
  const raw = { width: 1200, height: 800, channels: 3 }
  await sharp(randomBytes(raw.width * raw.height * 3), { raw }).png().toFile(file)
  const limit = (await sharp(file).jpeg({ quality: 88, chromaSubsampling: '4:4:4' }).toBuffer()).length
  const full = await encodeImage(file, limit, SEEDANCE)
  assert.ok(full.length <= limit)
  assert.equal((await sharp(full).metadata()).width, raw.width)
  const small = await encodeImage(file, 400000, SEEDANCE)
  const { width, height } = await sharp(small).metadata()
  assert.ok(small.length <= 400000 && width < raw.width && height >= 300)
  assert.ok(Math.abs(width / height - 1.5) < 0.005)
  await assert.rejects(encodeImage(file, 100, SEEDANCE), /无法在模型/)
})
