'use strict';

// The foundation name is used by the Ark control plane. Inference requires
// the exact dated ID selected by the administrator.
const FOUNDATION = 'coze-2-2-turbo';
const MODEL_ID = 'coze-2-2-turbo-261215';
const DISPLAY_NAME = 'Coze-2.2-Turbo';

function isFoundation(name) {
  return /^coze-2[.-]2-turbo$/i.test(name);
}

function isModel(name) {
  return isFoundation(String(name || '').replace(/-\d{6}$/, ''));
}

function isArk(config) {
  return /^(volcengine|volces|volc)$/i.test(config.provider) ||
    /^https:\/\/ark\.cn-beijing\.volces\.com(?:\/|$)/i.test(config.base_url);
}

function isDirect(config, model) {
  return model === MODEL_ID && isArk(config);
}

// Newly created project groups inherit model templates without credentials.
function needsApiKey(config, model) {
  return isDirect(config, model) && !String(config.api_key || '').trim();
}

function assertNewModel(config, model) {
  if (!isModel(model) || !isArk(config)) return;
  if (!/^coze-2-2-turbo-\d{6}$/.test(model)) {
    throw new Error(`请选择已开通的 Coze 日期版本，例如 ${MODEL_ID}`);
  }
  if (config.service_type && !['provider', 'text'].includes(config.service_type)) {
    throw new Error('请把 Coze-2.2-Turbo 添加到文本连接');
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

module.exports = { FOUNDATION, MODEL_ID, DISPLAY_NAME, isFoundation, isModel, isArk, isDirect, needsApiKey, assertNewModel, chatOptions };
