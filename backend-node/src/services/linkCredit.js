'use strict';

const { createHash } = require('node:crypto');

// LinkCredit's public engine IDs are the wire and billing IDs. The labels are
// only for display. Never infer an unrelated provider's capability from an ID.
const engines = new Map([
  ['Engine-2-1', 'GPT-6 Sol'],
  ['Engine-2-2', 'GPT-6 Luna'],
  ['Engine-2-3', 'GPT-6 Astra'],
  ['Engine-2-4', 'GPT-5.6 Luna'],
  ['Engine-2-5', 'GPT-5.6 Sol'],
  ['Engine-2-6', 'GPT-5.6 Terra'],
  ['Engine-2-7', 'GPT-6.1 Sol'],
  ['Engine-2-8', 'GPT-6.1 Terra'],
  ['Engine-2-9', 'GPT-6.2 Astra'],
  ['Engine-2-10', 'GPT-6.2 Sol'],
  ['Engine-2-11', 'GPT Image 2'],
  ['Engine-2-12', 'GPT Image 2.5 Flare'],
  ['Engine-2-13', 'GPT Image 2.5 Sunburst'],
  ['Engine-9-1', 'GPT-6.3 Astra'],
]);

function isProvider(config) {
  return String(config?.provider || '').trim().toLowerCase() === 'linkcredit';
}

function safeTag(value) {
  return typeof value === 'string' && /^[a-zA-Z0-9_.:-]{1,160}$/.test(value) && !/lc_|sk-/i.test(value) ? value : null;
}

function normalizedKey(value) {
  return String(value || '').trim().replace(/^Bearer\s+/i, '').trim();
}

function baseUrl(value) {
  const base = String(value || '').trim().replace(/\/+$/, '');
  if (!/^https:\/\/api(?:-us)?\.linkcretech\.com(?:\/v1)?$/.test(base)) {
    throw new Error('LinkCredit 仅支持广州或硅谷站点的 HTTPS 地址，请检查连接地址');
  }
  return base.endsWith('/v1') ? base : base + '/v1';
}

function capability(model) {
  const name = engines.get(model);
  if (!name) throw new Error('请选择 LinkCredit 模型列表中的 GPT 引擎编号（Engine ID）');
  return name.startsWith('GPT Image') ? 'image' : 'text';
}

function validateBinding(config, models) {
  if (!isProvider(config)) return;
  baseUrl(config.base_url);
  const type = config.service_type === 'storyboard_image' ? 'image' : config.service_type;
  if (!['image', 'text'].includes(type)) throw new Error('LinkCredit 仅支持 GPT 文本与图片模型');
  for (const id of models) {
    if (capability(id) !== type) throw new Error('LinkCredit 引擎与所选模型能力不符');
  }
  if (config.default_model && !models.includes(config.default_model)) throw new Error('默认模型必须是此连接的引擎编号');
}

function hasKey(config) {
  const key = normalizedKey(config.api_key);
  return !!key && !key.includes('****');
}

function catalogEntry(item) {
  if (!engines.has(item?.id)) return null;
  const tags = values => Array.isArray(values) ? values.filter(value => typeof value === 'string' && /^[a-z_]{1,48}$/.test(value)) : [];
  const capabilities = item.capabilities || {};
  const type = capability(item.id);
  const operations = tags(item.supported_api_operations);
  if (!operations.includes(type === 'image' ? 'images_generations' : 'chat_completions')) return null;
  const verified = ['verified', 'configured'].includes(capabilities.status);
  const inputs = verified ? tags(capabilities.input_modalities) : [];
  const outputs = verified ? tags(capabilities.output_modalities) : [];
  // A chat-only listing may omit modalities. Never send attachments or
  // request an image without an explicit declaration from the selected site.
  if (type === 'image' && !verified) return null;
  if (verified && (!inputs.includes('text') || !outputs.includes(type))) return null;
  return {
    id: item.id,
    display_name: engines.get(item.id),
    capability: type,
    supported_api_operations: operations,
    capabilities: {
      status: tags([capabilities.status])[0] || null,
      input_modalities: inputs,
      output_modalities: outputs,
    },
  };
}

// Only retain the sanitized list, scoped to this database, site and key.
// A restart, rotation or expired entry requires a new read, never a paid probe.
const catalogs = new WeakMap();
function cacheKey(config) {
  return createHash('sha256').update(baseUrl(config.base_url)).update('\0')
    .update(normalizedKey(config.api_key)).digest('hex');
}

function cacheCatalog(db, config, models) {
  if (!catalogs.has(db)) catalogs.set(db, new Map());
  const entries = catalogs.get(db);
  const key = cacheKey(config);
  entries.delete(key);
  if (!models) return;
  if (entries.size >= 100) entries.delete(entries.keys().next().value);
  entries.set(key, { expires: Date.now() + 300000, models });
}

async function checkAccess(db, actorId, config, ids, withImages = false) {
  if (!config.is_active || !hasKey(config)) throw new Error('请启用 LinkCredit 连接并保存该站点的 API Key');
  for (const id of ids) capability(id);
  const key = cacheKey(config);
  const cached = catalogs.get(db)?.get(key);
  if (!cached || cached.expires <= Date.now()) {
    await require('./modelDiscoveryService').discover(db, actorId, config.id);
  }
  const models = catalogs.get(db)?.get(key)?.models;
  for (const id of ids) {
    const entry = models?.get(id);
    if (!entry) throw new Error('当前 LinkCredit 站点和密钥未开放 ' + id + ' 所需接口，请重新获取模型');
    if (withImages && !entry.capabilities.input_modalities.includes('image')) {
      throw new Error('当前 LinkCredit 引擎未开放图片输入');
    }
  }
}

function activeBinding(db, userId, input) {
  const model = input.provider_model || input.model;
  const tenant = require('./tenantService').tenantForUser(db, userId);
  const configs = require('./aiConfigService').listConfigs(db, input.service_type, { tenant_id: tenant?.id });
  const config = configs.find(c => isProvider(c) && c.is_active && hasKey(c) && c.model.includes(model)
    && (!input.config_id || Number(input.config_id) === c.id) && (c.billing_key || model) === input.model);
  if (!config) throw new Error('当前项目组没有可用的 LinkCredit 模型绑定');
  validateBinding(config, config.model);
  const row = db.prepare("SELECT status FROM ai_model_catalog WHERE model=? AND service_type=?").get(model, config.service_type);
  if (row?.status !== 'active') throw new Error('请先发布价格并上架 LinkCredit 模型');
  return { config, tenantId: tenant?.id || null };
}

function billingBinding(db, userId, input) {
  const { config } = activeBinding(db, userId, input);
  const trialId = require('./gptTrialService').binding(db, config);
  return { version: 1, config_id: config.id, site: baseUrl(config.base_url), ...(trialId ? { trial_id: trialId } : {}) };
}

async function prepareDispatch(db, config, model, authorizationId, withImages) {
  const auth = authorizationId && require('./billingService').getAuthorization(db, authorizationId);
  const actor = require('./billingRequestContext').current()?.actor;
  const binding = auth?.snapshot?.linkcredit;
  if (binding?.version !== 1 || binding.config_id !== config.id || binding.site !== baseUrl(config.base_url)
      || auth.snapshot.provider_model !== model || (actor && actor.id !== auth.user_id)) {
    throw new Error('LinkCredit 调用与预授权不符，已停止提交');
  }
  await checkAccess(db, auth.user_id, config, [model], withImages);
  return auth;
}

// Directory refreshes and reference downloads can take time. Recheck the
// original user's binding after all awaits, immediately before ledger.begin.
function assertDispatch(db, config, auth) {
  const model = auth.snapshot.provider_model;
  const { config: current, tenantId } = activeBinding(db, auth.user_id, {
    service_type: auth.snapshot.service_type, model: auth.snapshot.model, provider_model: model, config_id: config.id,
  });
  const trialId = require('./gptTrialService').binding(db, current);
  if (tenantId !== auth.tenant_id || current.api_key !== config.api_key || current.base_url !== config.base_url
      || trialId !== (auth.snapshot.linkcredit.trial_id || null)) {
    throw new Error('LinkCredit 连接已变更，请重新选择模型');
  }
  if (auth.drama_id && !require('./projectAccessService').access(db, auth.drama_id, auth.user_id)?.can_edit) {
    throw new Error('项目不存在或无权计费到该项目');
  }
  if (db.prepare("SELECT 1 FROM billing_transactions WHERE authorization_id=? AND type IN ('settlement','void')").get(auth.id)
      || db.prepare('SELECT 1 FROM billing_reconciliation_cases WHERE authorization_id=?').get(auth.id)
      || (capability(model) === 'image' && db.prepare('SELECT 1 FROM cost_calls WHERE authorization_id=?').get(auth.id))) {
    throw new Error('此请求已处理或正在对账，请勿重复提交');
  }
}

// A 4xx rejection with no usage can be released. A transport interruption,
// an accepted response or a failed local write cannot prove zero cost.
function reconcileSubmitted(db, authorizationId, reason) {
  const call = db.prepare(`SELECT c.user_id,c.provider_request_id,r.usage_json FROM cost_calls c
    LEFT JOIN cost_revisions r ON r.id=c.latest_revision_id
    WHERE c.authorization_id=? AND c.provider='linkcredit' AND c.status!='failed'
    ORDER BY c.submitted_at DESC,c.attempt DESC LIMIT 1`).get(authorizationId);
  if (!call) return false;
  require('./billingService').markPendingReconciliation(db, { id: call.user_id }, authorizationId, {
    provider_request_id: call.provider_request_id,
    observed_usage: call.usage_json ? JSON.parse(call.usage_json) : undefined,
    reason: 'LinkCredit 已提交，请核对实际费用。' + String(reason || '').slice(0, 180),
  });
  return true;
}

// Only new reservations carrying this adapter's marker participate. The cost
// ledger is written before sending, so a missing attempt is safe to release.
// Never replay an interrupted generation, even if no response was captured.
function recoverInterrupted(db) {
  const billing = require('./billingService');
  const rows = db.prepare(`SELECT a.id, a.user_id, a.snapshot_json, c.status AS reconciliation
    FROM gpt_operations op JOIN billing_transactions a ON a.id=op.authorization_id
    LEFT JOIN billing_reconciliation_cases c ON c.authorization_id=a.id
    WHERE a.type='authorization' AND json_valid(a.snapshot_json)
      AND NOT EXISTS (SELECT 1 FROM billing_transactions t WHERE t.authorization_id=a.id
        AND t.type IN ('settlement','void'))`).all();
  const result = { pending: 0, released: 0 };
  for (const row of rows) {
    const snapshot = JSON.parse(row.snapshot_json);
    if (snapshot?.linkcredit?.version !== 1 || snapshot?.gpt?.version !== 1) continue;
    db.transaction(() => {
      const pending = row.reconciliation || reconcileSubmitted(db, row.id, '服务在结算前中断，未自动重试');
      const message = pending ? 'LinkCredit 调用中断，费用待对账，未自动重试' : 'LinkCredit 调用未提交或已被拒绝，已释放预授权';
      if (!pending) billing.voidAuthorization(db, { id: row.user_id }, row.id, message);
      const at = new Date().toISOString();
      db.prepare(`UPDATE tool_runs SET status='failed', error_msg=?, updated_at=?
        WHERE billing_authorization_id=? AND owner_user_id=? AND status IN ('pending','processing')`)
        .run(message, at, row.id, row.user_id);
      const images = db.prepare(`UPDATE image_generations SET status='failed', error_msg=?, updated_at=?
        WHERE billing_authorization_id=? AND owner_user_id=? AND status IN ('pending','processing') RETURNING task_id`)
        .all(message, at, row.id, row.user_id);
      for (const image of images) {
        db.prepare(`UPDATE async_tasks SET status='failed', error=?, completed_at=?, updated_at=?
          WHERE id=? AND owner_user_id=? AND status IN ('pending','processing')`)
          .run(message, at, at, image.task_id, row.user_id);
      }
      if (!pending) result.released++;
      else if (!row.reconciliation) result.pending++;
    })();
  }
  return result;
}

module.exports = {
  isProvider, safeTag, normalizedKey, baseUrl, capability, catalogEntry, validateBinding, hasKey,
  displayName: id => engines.get(id), cacheCatalog, checkAccess, billingBinding, prepareDispatch, assertDispatch, reconcileSubmitted, recoverInterrupted,
};
