import test from 'node:test'
import assert from 'node:assert/strict'
import { checkImageFile, MAX_IMAGE_SIZE_MB } from '../src/constants/uploadLimits.js'

test('图片可上传至 100 MB，超出一个字节即提示压缩', () => {
  assert.equal(MAX_IMAGE_SIZE_MB, 100)
  const file = { type: 'image/png', size: 100 * 1024 ** 2 }
  assert.equal(checkImageFile(file).ok, true)
  const result = checkImageFile({ ...file, size: file.size + 1 })
  assert.equal(result.ok, false)
  assert.match(result.message, /不能超过 100MB/)
})
