'use strict'

const MB = 1024 ** 2
const SEEDANCE = Object.freeze({ max_bytes: 30 * MB, target_bytes: 24 * MB, max_side: 6000, request_bytes: 64 * MB })

// Keep the original aspect ratio. Only reduce dimensions after quality changes
// have failed, or when the long side itself exceeds the model's input limit.
async function encodeImage(filename, target, policy) {
  const sharp = require('sharp')
  const source = sharp(filename, { limitInputPixels: 100_000_000, failOn: 'error' })
  const original = await source.metadata()
  if (original.pages > 1) throw new Error('动态图无法自动压缩，请先选择静态图片')
  const long = Math.max(original.width, original.height)
  const short = Math.min(original.width, original.height)
  if (!(short >= 300 && long <= short * 2.5)) throw new Error('图片尺寸或宽高比不符合模型要求')
  let side = Math.min(policy.max_side, long)
  const minimum = Math.ceil(300 * long / short)
  const pipeline = source.rotate().flatten({ background: '#fff' })
  while (side >= minimum) {
    let bytes
    for (const quality of [95, 88, 80, 72]) {
      const image = pipeline.clone()
      if (side < long) image.resize({ width: side, height: side, fit: 'inside', withoutEnlargement: true })
      const { data, info } = await image.jpeg({ quality, chromaSubsampling: '4:4:4' }).toBuffer({ resolveWithObject: true })
      if (data.length <= target && Math.min(info.width, info.height) >= 300
        && Math.max(info.width, info.height) <= 2.5 * Math.min(info.width, info.height)) return data
      bytes = data.length
    }
    if (side === minimum) break
    side = Math.max(minimum, Math.floor(side * Math.min(0.85, 0.95 * Math.sqrt(target / bytes))))
  }
  throw new Error('无法在模型允许的尺寸内压缩，请减少参考图或更换图片')
}

const base64Bytes = bytes => Math.ceil(bytes / 3) * 4

// Plan with the actual transport (including Ark's local-first handling of
// mirrored images). Reserve space for JSON keys, URI prefixes and task options.
function planImages(entries, prompt, policy) {
  let fixed = Buffer.byteLength(JSON.stringify(String(prompt || ''))) + 4096
  const candidates = []
  for (const { asset, filename, url, inline } of entries) {
    fixed += 256
    if (asset.type !== 'image' || url.startsWith('asset://')) {
      fixed += inline ? base64Bytes(asset.file_size) : Buffer.byteLength(JSON.stringify(url))
      continue
    }
    const mandatory = asset.file_size >= policy.max_bytes || Math.max(asset.width, asset.height) > policy.max_side
    if (!mandatory && (!inline || !filename)) {
      fixed += inline ? base64Bytes(asset.file_size) : Buffer.byteLength(JSON.stringify(url))
      continue
    }
    candidates.push({ asset, filename, url, mandatory, bytes: base64Bytes(asset.file_size) })
  }
  const available = policy.request_bytes - fixed
  const overflow = () => new Error('Seedance 请求体超过 64 MB，请减少参考图片或音频后重试。未产生费用。')
  if (available < 0) throw overflow()
  if (candidates.every(item => !item.mandatory) && candidates.reduce((sum, item) => sum + item.bytes, 0) <= available) return null

  // The returned buffers exist only for this submission. Never put base64,
  // temporary paths or the optimized size into an asset or a retry snapshot.
  return async function prepareImages() {
    const copies = new Map()
    let remaining = available
    const sorted = candidates.sort((a, b) => Number(b.mandatory) - Number(a.mandatory) || b.bytes - a.bytes)
    let originalBytes = sorted.reduce((sum, item) => sum + item.bytes, 0)
    for (const [index, item] of sorted.entries()) {
      if (!item.mandatory && originalBytes <= remaining) break
      // Leave small files intact before sharing the rest between large ones.
      let budget = remaining
      let slots = sorted.length - index
      const others = sorted.slice(index + 1).filter(entry => !entry.mandatory).sort((a, b) => a.bytes - b.bytes)
      for (const other of others) {
        if (other.bytes >= budget / slots) break
        budget -= other.bytes
        slots--
      }
      const share = Math.floor(budget / slots / 4) * 3
      if (share <= 0) throw overflow()
      const name = item.asset.alias || item.asset.name || '参考图'
      if (!item.filename) throw new Error(`“${name}”缺少可读取的本地原图，无法优化，请重新导入。未产生费用。`)
      let data
      try {
        data = copies.get(item.url)
        if (!data || data.length > share) data = await encodeImage(item.filename, Math.min(share, policy.target_bytes), policy)
      } catch (error) {
        const reason = /^(动态图|图片尺寸|无法在模型)/.test(error.message) ? error.message : '请检查原图是否损坏，或重新导入'
        throw new Error(`“${name}”自动优化失败，${reason}。未产生费用。`)
      }
      copies.set(item.url, data)
      remaining -= base64Bytes(data.length)
      originalBytes -= item.bytes
    }
    if (originalBytes > remaining) throw overflow()
    return copies
  }
}

module.exports = { SEEDANCE, planImages, encodeImage }
