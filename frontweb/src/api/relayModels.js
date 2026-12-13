import request from '@/utils/request'
export const relayModelsAPI = {
  models: () => request.get('/relay-models', { timeout: 15000 }),
  quote: body => request.post('/relay-generations/quote', body),
  create: body => request.post('/relay-generations', body),
  list: () => request.get('/relay-generations', { timeout: 15000 }),
  get: id => request.get(`/relay-generations/${id}`),
  refresh: id => request.post(`/relay-generations/${id}/refresh`),
}
