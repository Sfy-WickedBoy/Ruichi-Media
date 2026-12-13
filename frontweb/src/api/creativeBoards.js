import request from '@/utils/request'
import { createClientRequestId } from '@/utils/requestId'

export const creativeBoardAPI = {
  list(options) { return request.get('/creative-boards', options) },
  create(name) { return request.post('/creative-boards', { name }) },
  get(id, options) { return request.get(`/creative-boards/${id}`, options) },
  update(id, body) { return request.put(`/creative-boards/${id}`, body) },
  remove(id) { return request.delete(`/creative-boards/${id}`) },
  deliveries(id) { return request.get(`/creative-boards/${id}/deliveries`, { timeout: 15000 }) },
  createDelivery(id, body) { return request.post(`/creative-boards/${id}/deliveries`, { ...body, idempotency_key: body.idempotency_key || createClientRequestId() }) },
  delivery(id, deliveryId) { return request.get(`/creative-boards/${id}/deliveries/${deliveryId}`) },
}
