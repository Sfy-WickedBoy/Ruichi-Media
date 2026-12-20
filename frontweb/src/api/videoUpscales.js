import request from '@/utils/request'
import { uploadVideoParts, useResumableUpload } from '@/utils/resumableUpload'

const endpoint = '/video-upscales'
const options = { errorHandledLocally: true }
export const MAX_UPSCALE_UPLOAD_BYTES = 2 * 1024 ** 3

export const videoUpscales = {
  list(before, networkPoll = false) { return request.get(endpoint, { ...options, networkPoll, timeout: 15000, params: { before } }) },
  get(id, networkPoll = false) { return request.get(`${endpoint}/${id}`, { ...options, networkPoll, timeout: 15000 }) },
  upload(file, onUploadProgress) {
    if (useResumableUpload(file)) return uploadVideoParts(request, file, { purpose: 'upscale', onUploadProgress })
    const data = new FormData()
    data.append('file', file)
    data.append('name', file.name)
    return request.post(endpoint, data, {
      ...options, timeout: 60 * 60 * 1000, headers: { 'Content-Type': 'multipart/form-data' }, onUploadProgress,
    })
  },
  quote(id, target) {
    return request.post(`${endpoint}/${id}/quote`, { target_resolution: target }, options)
  },
  submit(id, target, amountMicro) {
    return request.post(`${endpoint}/${id}/submit`, {
      target_resolution: target, amount_micro: amountMicro,
    }, options)
  },
  media(id, kind) { return `/api/v1${endpoint}/${id}/media/${kind}` },
}
