'use strict';

// A GPT allowance belongs to one member and one Shanghai calendar month.
// Only new LinkCredit authorizations create a row. Reads never grant credits.
const { randomUUID } = require('node:crypto');
const billing = () => require('./billingService');
const pointScale = 10000;
const pointsPerYuan = 100;
const yuanScale = pointScale * pointsPerYuan;
const now = () => new Date().toISOString();
const formatter = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit' });
const periodAt = (time = now()) => formatter.format(new Date(time));
const sites = { gz: 'https://api.linkcretech.com/v1', us: 'https://api-us.linkcretech.com/v1' };
const tokens = ['input_token', 'input_image_token', 'cache_token', 'output_token'];

function period(value) {
  const month = value == null ? periodAt() : String(value);
  if (!/^20\d\d-(0[1-9]|1[0-2])$/.test(month) || month > periodAt()) throw new Error('请选本月或历史月份');
  return month;
}
function safeNumber(big) {
  const value = Number(big);
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('金额超出可用范围');
  return value;
}
function yuanMicro(value) {
  const raw = String(value ?? '').trim();
  if (!/^\d{1,10}(\.\d{1,6})?$/.test(raw)) throw new Error('请填写非负人民币金额，最多六位小数');
  const [a, b = ''] = raw.split('.');
  return safeNumber(BigInt(a) * BigInt(yuanScale) + BigInt(b.padEnd(6, '0')));
}
function asAccount(row, month) {
  if (!row) return null;
  const current = row.period === month;
  return {
    ...row,
    period: month,
    account_scope: 'gpt',
    organization_id: null,
    account_name: 'GPT 积分',
    balance_micro: current ? row.balance_micro : row.total_recharged_micro,
    frozen_micro: current ? row.frozen_micro : 0,
    total_consumed_micro: current ? row.total_consumed_micro : 0,
  };
}
function readAccount(db, userId, month = periodAt()) {
  const row = db
    .prepare('SELECT * FROM gpt_monthly_accounts WHERE user_id=? AND period<=? ORDER BY period DESC LIMIT 1')
    .get(userId, month);
  return asAccount(row, month);
}
function summary(account) {
  if (!account) return null;
  const view = billing().publicAccount(account);
  return { ...view, period: account.period, monthly_credits: view.total_recharged, points_per_yuan: pointsPerYuan };
}
function currentAccount(db, userId, month = periodAt()) {
  const normal = summary(readAccount(db, userId, month));
  if (month !== periodAt()) return normal;
  const trials = require('./gptTrialService').grants(db, userId);
  if (!trials.length) return normal;
  if (normal?.monthly_credits) return { ...normal, trials };
  // Do not project the lifetime trial share as recurring monthly credit.
  const selected = trials.find(item => item.status === 'active') || trials[0];
  const account = require('./gptTrialService').account(db, userId, selected.connection_id);
  const view = billing().publicAccount(account);
  return {
    ...view,
    period: month,
    points_per_yuan: pointsPerYuan,
    monthly_credits: 0,
    available: selected.available,
    available_micro: billing().creditsToMicro(selected.available),
    trial: selected,
    trials,
  };
}
function materialize(db, account, at) {
  const result = db
    .prepare(
      `INSERT OR IGNORE INTO gpt_monthly_accounts
    (user_id,period,total_recharged_micro,balance_micro,updated_at) VALUES (?,?,?,?,?)`
    )
    .run(account.user_id, account.period, account.total_recharged_micro, account.total_recharged_micro, at);
  return result.changes > 0;
}
function reserveAccount(db, userId, month, at, priced) {
  const membership = require('./customerOrganizationService').membershipForUser(db, userId);
  if (membership && membership.status !== 'active') throw new Error('客户共享账户已停用，请联系运营管理员');
  const acct = readAccount(db, userId, month);
  if (priced?.linkcredit?.trial_id) {
    const trial = require('./gptTrialService').reserve(db, userId, priced);
    // gpt_operations references the reporting month. Keep a zero row if
    // there is no ordinary allowance. Trial funds never enter this table.
    const calendar = acct || { user_id: userId, period: month, total_recharged_micro: 0 };
    if (materialize(db, calendar, at) && calendar.total_recharged_micro) {
      grantEntry(db, calendar, calendar.total_recharged_micro, null, '每月 GPT 额度发放', at);
    }
    return trial;
  }
  if (!acct || acct.total_recharged_micro <= 0) throw new Error('尚未分配 GPT 积分，请联系管理员');
  if (materialize(db, acct, at)) grantEntry(db, acct, acct.total_recharged_micro, null, '每月 GPT 额度发放', at);
  return acct;
}
function originalAccount(db, userId, month) {
  const row = db.prepare('SELECT * FROM gpt_monthly_accounts WHERE user_id=? AND period=?').get(userId, month);
  if (!row) throw new Error('GPT 预授权对应的月度账户不存在');
  return asAccount(row, month);
}
function updateAccount(db, account, changes, at = now()) {
  if (account.trial_id) return require('./gptTrialService').updateAccount(db, account, changes, at);
  const fields = { ...account, ...changes };
  const updated = db
    .prepare(
      `UPDATE gpt_monthly_accounts SET balance_micro=?,frozen_micro=?,total_consumed_micro=?,
    total_recharged_micro=?,updated_at=? WHERE user_id=? AND period=?`
    )
    .run(
      fields.balance_micro,
      fields.frozen_micro,
      fields.total_consumed_micro,
      fields.total_recharged_micro,
      at,
      fields.user_id,
      fields.period
    );
  if (!updated.changes) throw new Error('GPT 账户不可用');
}
function grantEntry(db, account, delta, actorId, reason, at) {
  if (!delta) return;
  const tenantId = require('./tenantService').tenantForUser(db, account.user_id)?.id || null;
  db.prepare(
    `INSERT INTO billing_transactions
    (id,user_id,tenant_id,type,amount_micro,balance_after_micro,frozen_after_micro,reference_type,reference_id,reason,created_by,snapshot_json,created_at)
    VALUES(?,?,?,'adjustment',?,?,?,'gpt_allowance',?,?,?,?,?)`
  ).run(
    randomUUID(),
    account.user_id,
    tenantId,
    delta,
    account.balance_micro,
    account.frozen_micro,
    account.period,
    reason,
    actorId,
    JSON.stringify({
      account_scope: 'gpt',
      period: account.period,
      monthly_credits: account.total_recharged_micro / pointScale,
    }),
    at
  );
}
function setAllowances(db, actorId, input) {
  const key = String(input.idempotency_key || '').trim();
  const reason = String(input.reason || '').trim();
  if (!key || key.length > 150 || !reason || reason.length > 240) throw new Error('请填写调整原因和有效的请求编号');
  const ids = input.user_ids;
  if (
    !Array.isArray(ids) ||
    !ids.length ||
    ids.length > 10000 ||
    ids.some(id => !Number.isSafeInteger(id) || id < 1) ||
    new Set(ids).size !== ids.length
  )
    throw new Error('请选择有效且不重复的成员');
  if (input.monthly_credits == null || !/^\d{1,10}(\.\d{1,4})?$/.test(String(input.monthly_credits)))
    throw new Error('月额度必须为非负积分，最多四位小数');
  const amount = billing().creditsToMicro(input.monthly_credits);
  const month = String(input.period || periodAt());
  const request = JSON.stringify({ user_ids: [...ids].sort((a, b) => a - b), amount, reason, month });
  return db
    .transaction(() => {
      const prior = db.prepare('SELECT * FROM gpt_quota_updates WHERE idempotency_key=?').get(key);
      if (prior) {
        if (prior.actor_id !== actorId || prior.request_json !== request) throw new Error('请求编号已用于另一笔额度变更');
        return { ...JSON.parse(prior.result_json), reused: true };
      }
      const at = now();
      if (month !== periodAt(at)) throw new Error('仅可设置本月及后续的额度，请刷新');
      const select = db.prepare('SELECT id,is_active,username FROM users WHERE id=?');
      const diffs = [];
      for (const id of ids) {
        const user = select.get(id);
        if (!user?.is_active) throw new Error('成员不存在或已停用，请刷新列表');
        const current = readAccount(db, id, month);
        const row = current || {
          user_id: id,
          period: month,
          total_recharged_micro: 0,
          balance_micro: 0,
          frozen_micro: 0,
          total_consumed_micro: 0,
        };
        if (row.total_consumed_micro + row.frozen_micro > amount)
          throw new Error(`${user.username} 的本月已用与冻结之和超过新额度`);
        const created = materialize(db, row, at);
        const next = { ...row, total_recharged_micro: amount, balance_micro: amount - row.total_consumed_micro };
        const delta = amount - (created ? 0 : row.total_recharged_micro);
        updateAccount(db, row, next, at);
        grantEntry(db, next, delta, actorId, reason, at);
        diffs.push({ user_id: id, previous_micro: row.total_recharged_micro, delta_micro: delta });
      }
      const result = { period: month, count: ids.length, monthly_credits: amount / pointScale, reused: false };
      db.prepare('INSERT INTO gpt_quota_updates VALUES (?,?,?,?,?,?)').run(
        key,
        actorId,
        month,
        request,
        JSON.stringify(result),
        at
      );
      billing().audit(db, actorId, 'billing.gpt.allowance', 'gpt_month', month, {
        ...result,
        reason,
        changes: diffs,
        idempotency_key: key,
      });
      return result;
    })
    .immediate();
}

function register(db, authId, snapshot, userId, at) {
  const binding = snapshot.linkcredit;
  const site = Object.keys(sites).find(k => sites[k] === binding.site);
  if (!site) throw new Error('GPT 计费站点不明确');
  db.prepare(`INSERT INTO gpt_operations (authorization_id,user_id,period,site,engine,created_at) VALUES (?,?,?,?,?,?)`).run(
    authId,
    userId,
    snapshot.gpt.period,
    site,
    snapshot.provider_model,
    at
  );
  if (binding.trial_id) require('./gptTrialService').register(db, authId, binding.trial_id, userId);
}

function snapshot(at) {
  return { version: 1, period: periodAt(at), points_per_yuan: pointsPerYuan };
}

function tokenMeters(type) {
  return type === 'text' ? ['input_token', 'cache_token', 'output_token'] : [...tokens];
}
function priceReady(type, items) {
  const has = meter => items.some(item => item.meter === meter);
  if (type !== 'text' && has('image')) return items.every(item => item.meter === 'image');
  return tokenMeters(type).every(has);
}
// Only a provisional hold. Delivered images always require measured tokens.
// Preserve the original quantity contract for old per-image price books.
function reservation(type, usage, ctx, byMeter) {
  if (type === 'text' || byMeter.has('image')) return usage;
  const count = usage.image;
  if (!Number.isSafeInteger(count) || count < 1 || count > 500) throw new Error('请提供有效的 GPT 图片数量');
  const refs = Number(ctx?.input_image_count || (ctx?.has_image_input ? 1 : 0));
  if (!Number.isSafeInteger(refs) || refs < 0 || refs > 16) throw new Error('参考图片数量无效');
  return { input_token: 1024 * count, input_image_token: 1024 * refs * count, output_token: 2048 * count };
}

const natural = v => Number.isSafeInteger(v) && v >= 0;
// Keep numeric usage evidence, including reasoning/output detail. Do not keep
// supplier payloads, prompts, image bytes, error strings or secret-like fields.
function reportedUsage(raw, depth = 0) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || depth > 4) return null;
  const saved = {};
  for (const [key, val] of Object.entries(raw)) {
    if (!/^[a-z_]{1,64}$/.test(key) || !/(tokens?|tokens?_details|tokens?_count|generated_images)$/.test(key)) continue;
    if (natural(val)) saved[key] = val;
    else if (key.endsWith('_details')) saved[key] = reportedUsage(val, depth + 1);
  }
  return Object.keys(saved).length ? saved : null;
}
function measured(raw, snap) {
  const image = snap.service_type !== 'text';
  const details = raw?.input_tokens_details ?? raw?.prompt_tokens_details;
  const input = raw?.input_tokens ?? raw?.prompt_tokens;
  const output = raw?.output_tokens ?? raw?.completion_tokens ?? raw?.output_tokens_details?.image_tokens;
  const cache = details?.cached_tokens ?? 0;
  if (
    ![input, output, cache].every(natural) ||
    cache > input ||
    !natural(input + output) ||
    (!input && !output) ||
    (raw.total_tokens != null && raw.total_tokens !== input + output)
  )
    return null;
  if (image && raw.output_tokens_details?.image_tokens != null && raw.output_tokens_details.image_tokens !== output)
    return null;
  const hasImage = details?.image_tokens != null;
  if (image && !hasImage && snap.pricing_context?.has_image_input) return null;
  const picture = details?.image_tokens ?? 0;
  const text = details?.text_tokens ?? input - picture;
  if (![picture, text].every(natural) || text + picture !== input) return null;
  const split = details?.cached_tokens_details;
  const ct = split?.text_tokens ?? (picture ? 0 : cache);
  const ci = split?.image_tokens ?? (text ? 0 : cache);
  if (![ct, ci].every(natural) || ct + ci !== cache || ct > text || ci > picture) return null;
  return { input_token: text - ct, input_image_token: picture - ci, cache_token: cache, output_token: output };
}
function billable(snap, usage) {
  if (snap.rates.some(r => r.meter === 'image')) return { image: 1 };
  const parts = { ...usage };
  if (!snap.rates.some(r => r.meter === 'input_image_token')) {
    parts.input_token += parts.input_image_token;
    delete parts.input_image_token;
  }
  return parts;
}
function recordResponse(db, callId, authId, raw) {
  const auth = billing().getAuthorization(db, authId);
  const snap = auth?.snapshot;
  if (snap?.gpt?.version !== 1) return;
  const reported = reportedUsage(raw);
  const usage = measured(raw, snap);
  const list =
    usage && !snap.rates.some(r => r.meter === 'image')
      ? billing().snapshotCalculation(snap, billable(snap, usage)).amount_micro
      : null;
  db.prepare(
    `INSERT INTO gpt_call_charges (call_id,authorization_id,raw_usage_json,usage_json,list_micro)
    VALUES(?,?,?,?,?) ON CONFLICT(call_id) DO UPDATE SET
      raw_usage_json=COALESCE(gpt_call_charges.raw_usage_json,excluded.raw_usage_json),
      usage_json=COALESCE(gpt_call_charges.usage_json,excluded.usage_json),
      list_micro=COALESCE(gpt_call_charges.list_micro,excluded.list_micro)`
  ).run(callId, authId, reported ? JSON.stringify(reported) : null, usage ? JSON.stringify(usage) : null, list);
  if (snap.linkcredit?.trial_id) require('./gptTrialService').stopIfSpent(db, authId);
}
// Called in the settlement transaction. A statement can fill one missing
// response, but an aggregate cannot be split between retries by guessing.
function recordManualUsage(db, authId, actual) {
  if ('image' in actual.usage) return;
  const calls = db
    .prepare(
      `SELECT id FROM cost_calls
    WHERE authorization_id=? AND provider='linkcredit' AND status!='failed' LIMIT 2`
    )
    .all(authId);
  if (calls.length !== 1) return;
  const usage = Object.fromEntries(tokens.map(meter => [meter, actual.usage[meter] ?? 0]));
  db.prepare(
    `INSERT INTO gpt_call_charges(call_id,authorization_id,usage_json,list_micro,manual_usage)
    VALUES (?,?,?,?,1) ON CONFLICT(call_id) DO UPDATE SET usage_json=excluded.usage_json,
      list_micro=excluded.list_micro,manual_usage=1 WHERE gpt_call_charges.usage_json IS NULL`
  ).run(calls[0].id, authId, JSON.stringify(usage), actual.amount_micro);
}

function verifiedSettlement(db, auth, snap, input) {
  const isLegacy = snap.rates.some(r => r.meter === 'image');
  if (isLegacy) {
    if (input.usage?.image !== 1) throw new Error('GPT 图片需核验单张归档结果');
    return { image: 1 };
  }
  if (input.reconciliation_case_id) {
    const supplied = input.usage || {};
    if (!snap.rates.every(rate => natural(supplied[rate.meter])) || !Object.values(supplied).some(n => natural(n) && n > 0))
      throw new Error('请按账单填写所有 GPT 用量项');
    return supplied;
  }
  const attempts = db
    .prepare(
      `SELECT c.status,q.usage_json FROM cost_calls c LEFT JOIN gpt_call_charges q ON q.call_id=c.id
    WHERE c.authorization_id=? AND c.provider='linkcredit' AND c.status!='failed'`
    )
    .all(auth.id);
  if (!attempts.length || attempts.some(r => r.status !== 'completed' || !r.usage_json))
    throw new Error('供应商未提供完整的 GPT 用量，等待核对');
  const sum = {};
  for (const attempt of attempts) {
    const parts = billable(snap, JSON.parse(attempt.usage_json));
    for (const [k, v] of Object.entries(parts)) sum[k] = (sum[k] || 0) + v;
  }
  return sum;
}

module.exports = {
  summary,
  currentAccount,
  readAccount,
  reserveAccount,
  originalAccount,
  updateAccount,
  setAllowances,
  snapshot,
  register,
  tokenMeters,
  priceReady,
  reservation,
  recordResponse,
  verifiedSettlement,
  recordManualUsage,
  periodAt,
  period,
  asAccount,
  sites,
  tokens,
  pointsPerYuan,
  pointScale,
  yuanScale,
  yuanMicro,
  measured,
};
