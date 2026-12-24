'use strict';

// A trial belongs to one credential, across all models, users and calendar months.
// Use the same integer unit as GPT billing (one millionth of a yuan at list price).
const { createHash } = require('node:crypto');
const link = require('./linkCredit');
const billing = () => require('./billingService');
const gpt = () => require('./gptBillingService');
const trialError = message => Object.assign(new Error(message), { code: 'GPT_TRIAL' });
const now = () => new Date().toISOString();
const digest = key => createHash('sha256').update(link.normalizedKey(key)).digest('hex');
const points = value => value / gpt().pointScale;
const limit = (db, id) => db.prepare('SELECT * FROM gpt_trial_limits WHERE connection_id=?').get(id);
const members = (db, id) =>
  db.prepare('SELECT user_id FROM gpt_trial_members WHERE connection_id=? ORDER BY user_id').pluck().all(id);

const internalUsers = `SELECT u.id FROM users u JOIN operations_effective_members m ON m.user_id=u.id AND m.scope='internal'
      WHERE u.is_active=1 AND NOT EXISTS (SELECT 1 FROM customer_organization_memberships WHERE user_id=u.id)
      AND NOT EXISTS (SELECT 1 FROM operations_individual_customers WHERE user_id=u.id)
      AND NOT EXISTS (SELECT 1 FROM tenant_memberships tm JOIN tenants t ON t.id=tm.tenant_id
        WHERE tm.user_id=u.id AND t.status!='active')`;

function assertInternal(db, uid) {
  if (!db.prepare(`${internalUsers} AND u.id=?`).get(uid)) throw trialError('试用仅限名单内仍启用的内部成员');
}

function stage(db, actorId, input) {
  const id = input.connection_id;
  const requestId = String(input.idempotency_key || '').trim();
  const reason = String(input.reason || '').trim();
  const ids = input.user_ids;
  const cap = gpt().yuanMicro(input.limit_yuan);
  if (!Number.isSafeInteger(id) || id < 1 || !requestId || requestId.length > 150 || !reason || reason.length > 240) {
    throw trialError('请提供试用连接、请求编号和分配原因');
  }
  if (
    !Array.isArray(ids) ||
    !ids.length ||
    ids.length > 10000 ||
    ids.some(v => !Number.isSafeInteger(v) || v < 1) ||
    new Set(ids).size !== ids.length ||
    cap < ids.length
  )
    throw trialError('请核对试用成员和总额度');
  const share = Math.floor(cap / ids.length);
  const ordered = [...ids].sort((a, b) => a - b);
  return db
    .transaction(() => {
      const existing = db.prepare('SELECT * FROM gpt_trial_limits WHERE request_id=? OR connection_id=?').get(requestId, id);
      if (existing) {
        if (
          existing.request_id !== requestId ||
          existing.connection_id !== id ||
          existing.created_by !== actorId ||
          existing.limit_micro !== cap ||
          JSON.stringify(ordered) !== JSON.stringify(members(db, id))
        ) {
          throw trialError('试用已分配或请求编号冲突，不能重复发放');
        }
        return { ...view(db, id), reused: true };
      }
      const c = require('./providerConnectionService').get(db, id);
      if (!link.isProvider(c) || !link.hasKey(c) || c.is_active || c.owner_tenant_id) {
        throw trialError('仅可为已停用且凭据齐全的 GPT 共享连接分配试用');
      }
      const fingerprint = digest(c.api_key);
      if (
        db.prepare('SELECT 1 FROM gpt_trial_limits WHERE credential_digest=?').get(fingerprint) ||
        db.prepare('SELECT 1 FROM ai_service_configs WHERE provider_connection_id=?').get(id)
      ) {
        throw trialError('试用需使用未分配过且尚未绑定模型的新连接');
      }
      const duplicate = db.prepare(`SELECT 1 FROM (
      SELECT api_key FROM ai_provider_connections WHERE id<>?
      UNION ALL SELECT api_key FROM ai_service_configs WHERE deleted_at IS NULL AND api_key<>''
    ) WHERE TRIM(CASE WHEN LOWER(SUBSTR(TRIM(api_key),1,7))='bearer ' THEN SUBSTR(TRIM(api_key),8) ELSE api_key END)=? LIMIT 1`);
      if (duplicate.get(id, link.normalizedKey(c.api_key))) throw trialError('此凭据已有其他连接或配置');
      const at = now();
      db.prepare(
        `INSERT INTO gpt_trial_limits
      (connection_id,credential_digest,base_url,limit_micro,member_count,share_micro,created_at,created_by,request_id)
      VALUES(?,?,?,?,?,?,?,?,?)`
      ).run(id, fingerprint, link.baseUrl(c.base_url), cap, ids.length, share, at, actorId, requestId);
      const grant = db.prepare(`INSERT INTO gpt_trial_members
      (connection_id,user_id,total_recharged_micro,balance_micro,updated_at) VALUES (?,?,?,?,?)`);
      for (const uid of ordered) {
        assertInternal(db, uid);
        grant.run(id, uid, share, share, at);
      }
      billing().audit(db, actorId, 'billing.gpt.trial.stage', 'provider_connection', id, {
        request_id: requestId,
        reason,
        limit_micro: cap,
        share_micro: share,
        user_ids: ordered,
        remaining_unassigned_micro: cap - share * ids.length,
      });
      return { ...view(db, id), reused: false };
    })
    .immediate();
}

// Quota and supplier cost are different. Conservatively count the larger of the
// outstanding hold, ledger charge, measured list price and confirmed payment.
// Missing usage after submission cannot silently release the shared budget.
function exposure(db, id) {
  const rollup = db
    .prepare(
      `SELECT
      COALESCE(SUM(MAX(IFNULL(l.charged_micro,0),IFNULL(q.list_micro,0),IFNULL(q.paid_micro,0))),0) spent,
      COALESCE(SUM(MAX(CASE WHEN l.charged_micro IS NULL AND v.id IS NULL THEN a.amount_micro ELSE 0 END,
        IFNULL(l.charged_micro,0),IFNULL(q.list_micro,0),IFNULL(q.paid_micro,0))),0) committed,
      COUNT(CASE WHEN c.id IS NOT NULL AND c.status<>'failed' AND q.paid_micro IS NULL AND q.list_micro IS NULL
        AND l.charged_micro IS NULL THEN 1 END) uncertain
    FROM gpt_trial_authorizations t JOIN billing_transactions a ON a.id=t.authorization_id
    LEFT JOIN cost_calls c ON c.id=t.call_id
    LEFT JOIN gpt_call_charges q ON q.call_id=t.call_id
    LEFT JOIN billing_transactions v ON v.authorization_id=a.id AND v.type='void'
    LEFT JOIN billing_usage_logs l ON l.authorization_id=a.id WHERE t.connection_id=?`
    )
    .get(id);
  return rollup;
}

function view(db, id) {
  const plan = limit(db, id);
  if (!plan) return undefined;
  const cost = exposure(db, id);
  return {
    connection_id: id,
    limit_yuan: plan.limit_micro / gpt().yuanScale,
    member_count: plan.member_count,
    credits_each: points(plan.share_micro),
    allocated_credits: points(plan.share_micro * plan.member_count),
    remaining_credits: points(Math.max(0, plan.share_micro * plan.member_count - cost.committed)),
    pending: cost.uncertain,
    stopped: !!plan.stopped_at,
    confirmed: !!plan.confirmed_at,
  };
}

function assertUniqueKey(db, key, connectionId = null) {
  if (!link.normalizedKey(key)) return;
  const hit = db.prepare('SELECT connection_id FROM gpt_trial_limits WHERE credential_digest=?').get(digest(key));
  if (hit && hit.connection_id !== Number(connectionId))
    throw trialError('试用凭据已绑定专用连接，不可在其他连接或独立配置中复用');
}

function onSave(db, actorId, old, next, input) {
  assertUniqueKey(db, next.api_key, old?.id);
  if (!old || !link.isProvider(old)) return;
  const plan = limit(db, old.id);
  if (!plan) return;
  if (!link.isProvider(next) || next.base_url !== plan.base_url || digest(next.api_key) !== plan.credential_digest) {
    throw trialError('试用连接的站点和凭据已锁定，正式使用请另建连接');
  }
  const active = next.is_active !== false && next.is_active !== 0;
  if (active && plan.stopped_at) throw trialError('本次 GPT 试用已结束，不能重新启用');
  if (active === !!old.is_active) return;
  const platformOnly = input.trial_limit_mode === 'platform_only' && input.accept_supplier_overage === true && input.confirm_trial_cap !== true;
  if (active && !platformOnly && input.confirm_trial_cap !== true) throw trialError('启用前请先确认供应商已限制这把 Key 的剩余实扣金额');
  const at = now();
  db.prepare('UPDATE gpt_trial_limits SET confirmed_at=?,confirmed_by=? WHERE connection_id=?').run(
    active ? at : null,
    active ? actorId : null,
    old.id
  );
  billing().audit(
    db,
    actorId,
    active ? (platformOnly ? 'billing.gpt.trial.platform_limit' : 'billing.gpt.trial.confirm') : 'billing.gpt.trial.pause',
    'provider_connection',
    old.id,
    { ...(active ? { supplier_cap_confirmed: !platformOnly } : {}), limit_micro: plan.limit_micro, remaining_credits: view(db, old.id).remaining_credits }
  );
}

function binding(db, config) {
  const id = config.provider_connection_id;
  const plan = id && limit(db, id);
  if (!plan) {
    assertUniqueKey(db, config.api_key);
    return null;
  }
  if (
    !plan.confirmed_at ||
    plan.stopped_at ||
    plan.base_url !== link.baseUrl(config.base_url) ||
    digest(config.api_key) !== plan.credential_digest
  ) {
    throw trialError('GPT 试用未开启或已结束');
  }
  return id;
}

function account(db, userId, connectionId) {
  const row = db.prepare('SELECT * FROM gpt_trial_members WHERE connection_id=? AND user_id=?').get(connectionId, userId);
  if (!row) throw trialError('当前账号未分配此连接的 GPT 试用积分');
  return { ...row, trial_id: connectionId, account_scope: 'gpt', account_name: 'GPT 试用积分', organization_id: null };
}

function checkRoom(db, id, extra) {
  const plan = limit(db, id);
  const cost = exposure(db, id);
  const max = plan.share_micro * plan.member_count;
  if (!plan.confirmed_at || plan.stopped_at || cost.spent >= max || cost.committed + extra > max)
    throw trialError('此次 GPT 试用的共用额度不足');
  if (cost.uncertain) throw trialError('GPT 试用正在处理或核对上一笔用量，请稍后再试');
}

function reserve(db, userId, priced) {
  const id = priced.linkcredit.trial_id;
  assertInternal(db, userId);
  if (!priced.amount_micro || priced.rates.some(r => r.meter === 'image' || r.is_free || !r.unit_price_micro)) {
    throw trialError('试用仅支持已核准、按 Token 计费的 GPT 价目');
  }
  const acct = account(db, userId, id);
  checkRoom(db, id, priced.amount_micro);
  if (acct.balance_micro - acct.frozen_micro < priced.amount_micro)
    throw trialError('个人 GPT 试用积分不足，不会使用其他账户余额');
  return acct;
}

function updateAccount(db, acct, fields, at) {
  const next = { ...acct, ...fields };
  const changed = db
    .prepare(
      `UPDATE gpt_trial_members SET balance_micro=?,frozen_micro=?,total_consumed_micro=?,updated_at=?
    WHERE connection_id=? AND user_id=?`
    )
    .run(next.balance_micro, next.frozen_micro, next.total_consumed_micro, at, acct.trial_id, acct.user_id);
  if (!changed.changes) throw trialError('GPT 试用账户不可用');
}

function register(db, authorizationId, connectionId, userId) {
  db.prepare('INSERT INTO gpt_trial_authorizations(authorization_id,connection_id,user_id) VALUES(?,?,?)').run(
    authorizationId,
    connectionId,
    userId
  );
}

// This runs inside the same write transaction as cost_calls. A paid retry or
// concurrent dispatch cannot consume a second attempt on the same reservation.
function begin(db, input, beginCall) {
  return db
    .transaction(() => {
      const id = binding(db, input.config);
      const auth = db.prepare('SELECT * FROM gpt_trial_authorizations WHERE authorization_id=?').get(input.authorization_id);
      if (!auth && !id) return beginCall();
      if (!auth || auth.connection_id !== id || auth.call_id) throw trialError('GPT 试用预授权不匹配或已提交');
      const live = require('./providerConnectionService').get(db, id);
      if (!live?.is_active || live.api_key !== input.config.api_key) throw trialError('GPT 试用已暂停');
      assertInternal(db, auth.user_id);
      checkRoom(db, id, 0);
      const callId = beginCall();
      const claim = db
        .prepare('UPDATE gpt_trial_authorizations SET call_id=? WHERE authorization_id=? AND call_id IS NULL')
        .run(callId, input.authorization_id);
      if (!claim.changes || !callId) throw trialError('试用请求已提交，请勿重复调用');
      return callId;
    })
    .immediate();
}

function stopIfSpent(db, authId) {
  const item = db.prepare('SELECT connection_id FROM gpt_trial_authorizations WHERE authorization_id=?').get(authId);
  if (!item) return;
  const id = item.connection_id;
  const plan = limit(db, id);
  if (plan.stopped_at) return;
  const cost = exposure(db, id);
  if (cost.spent < plan.share_micro * plan.member_count) return;
  db.transaction(() => {
    const at = now();
    const changed = db
      .prepare('UPDATE gpt_trial_limits SET stopped_at=? WHERE connection_id=? AND stopped_at IS NULL')
      .run(at, id);
    if (!changed.changes) return;
    db.prepare('UPDATE ai_provider_connections SET is_active=0,updated_at=? WHERE id=?').run(at, id);
    billing().audit(db, 0, 'billing.gpt.trial.stop', 'provider_connection', id, {
      authorization_id: authId,
      spent_micro: cost.spent,
    });
  }).immediate();
}

function grants(db, userId = null) {
  return db
    .prepare(
      `SELECT a.user_id,a.connection_id,c.is_active,p.stopped_at,p.confirmed_at,
        a.user_id IN (${internalUsers}) AS eligible,
        a.total_recharged_micro,a.total_consumed_micro,a.balance_micro,a.frozen_micro,a.updated_at
    FROM gpt_trial_members a JOIN gpt_trial_limits p ON p.connection_id=a.connection_id
    JOIN ai_provider_connections c ON c.id=p.connection_id
    WHERE (? IS NULL OR a.user_id=?) ORDER BY p.created_at DESC`
    )
    .all(userId, userId)
    .map(row => {
      const status = row.stopped_at ? 'stopped' : row.is_active && row.confirmed_at && row.eligible ? 'active' : 'paused';
      return {
        user_id: row.user_id,
        connection_id: row.connection_id,
        status,
        credits: points(row.total_recharged_micro),
        used: points(row.total_consumed_micro),
        frozen: points(row.frozen_micro),
        available: status === 'active' ? points(row.balance_micro - row.frozen_micro) : 0,
      };
    });
}

module.exports = {
  stage,
  view,
  assertUniqueKey,
  onSave,
  binding,
  account,
  reserve,
  updateAccount,
  register,
  begin,
  stopIfSpent,
  grants,
};
