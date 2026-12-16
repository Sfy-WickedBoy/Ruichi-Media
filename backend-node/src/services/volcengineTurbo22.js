'use strict';

// Ark's two Turbo 2.2 models share the request and tariff format. Keep their
// dated inference IDs, permissions, billing keys and cost snapshots separate.
const families = new Map([
  ['coze-2-2-turbo', { id: 'coze-2-2-turbo-261215', label: 'Coze-2.2-Turbo' }],
  ['doubao-seed-2-2-turbo', { id: 'doubao-seed-2-2-turbo-261215', label: 'Doubao-Seed-2.2-Turbo' }],
]);
const labels = new Map([...families.values()].map(({ id, label }) => [id, label]));

function foundation(name) {
  const key = String(name || '').toLowerCase().replace('2.2-turbo', '2-2-turbo');
  return families.has(key) ? key : null;
}

function modelFamily(name) {
  return foundation(String(name || '').replace(/-\d{6}$/, ''));
}

function isVersion(model) {
  return labels.has(model);
}

function displayName(model) {
  return labels.get(model) || model;
}

function isArk(config) {
  return /^(volcengine|volces|volc)$/i.test(config.provider) ||
    /^https:\/\/ark\.cn-beijing\.volces\.com(?:\/|$)/i.test(config.base_url);
}

function isDirect(config, model) {
  return isVersion(model) && isArk(config);
}

// Newly created project groups inherit model templates without credentials.
function needsApiKey(config, model) {
  return isDirect(config, model) && !String(config.api_key || '').trim();
}

function assertNewModel(config, model) {
  const family = modelFamily(model);
  if (!family || !isArk(config)) return;
  const { id, label } = families.get(family);
  if (!model.startsWith(family + '-') || !/-\d{6}$/.test(model)) {
    throw new Error(`请选择已开通的 ${label} 日期版本，例如 ${id}`);
  }
  if (config.service_type && !['provider', 'text'].includes(config.service_type)) {
    throw new Error(`请把 ${label} 添加到文本连接`);
  }
}

function chatOptions(config, body) {
  if (!isDirect(config, body.model)) return body;
  if (needsApiKey(config, body.model)) throw new Error('请先为当前项目组配置火山方舟 API Key');
  // Temperature is fixed and usage arrives on the finish chunk. The existing
  // structured writing and vision budgets must be available for the answer.
  const { temperature, stream_options, ...request } = body;
  return { ...request, thinking: { type: 'disabled' } };
}

module.exports = { foundation, modelFamily, isVersion, displayName, isArk, isDirect, needsApiKey, assertNewModel, chatOptions };
