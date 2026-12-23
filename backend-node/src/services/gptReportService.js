'use strict';

const gpt = require('./gptBillingService');
const billing = require('./billingService');
const link = require('./linkCredit');
const { pointScale, yuanScale, pointsPerYuan, tokens } = gpt;
const now = () => new Date().toISOString();
const yuan = value => (value == null ? null : value / yuanScale);
const percent = (amount, rate) => Number((BigInt(amount) * BigInt(rate) + 50n) / 100n);
const siteName = code => (code === 'gz' ? '广州' : '硅谷');
const discount = (month, engine, rate) => (engine === 'Engine-9-1' && month <= '2027-01' ? 70 : rate);

function rates(db, month) {
  const totals = db
    .prepare(
      `SELECT o.site, SUM(q.list_micro) AS amount
    FROM gpt_operations o JOIN gpt_call_charges q ON q.authorization_id=o.authorization_id
    WHERE o.period=? GROUP BY o.site`
    )
    .all(month);
  const confirmed = db.prepare('SELECT * FROM gpt_monthly_rates WHERE period=?').all(month);
  return Object.keys(gpt.sites).map(site => {
    const gross = totals.find(row => row.site === site)?.amount || 0;
    // Provisional tier, evaluated per site over measurable GPT list-price spend.
    // The vendor may include other products: a statement override takes precedence.
    const estimate = gross > 50000 * yuanScale ? 78 : gross >= 30000 * yuanScale ? 80 : 85;
    const override = confirmed.find(row => row.site === site);
    return {
      site,
      name: siteName(site),
      list_yuan: yuan(gross),
      pay_percent: override?.pay_percent ?? estimate,
      manual: !!override,
      estimated_percent: estimate,
      astra_percent: discount(month, 'Engine-9-1', override?.pay_percent ?? estimate),
    };
  });
}

function setRate(db, actorId, input) {
  const month = gpt.period(input.period);
  const site = input.site,
    rate = input.pay_percent;
  if (!Object.hasOwn(gpt.sites, site) || ![85, 80, 78, null].includes(rate) || !input.period)
    throw new Error('请核对站点、账期和采购折扣');
  return db
    .transaction(() => {
      const before = db.prepare('SELECT pay_percent FROM gpt_monthly_rates WHERE period=? AND site=?').get(month, site);
      if (rate === null) db.prepare('DELETE FROM gpt_monthly_rates WHERE period=? AND site=?').run(month, site);
      else
        db.prepare(
          `INSERT INTO gpt_monthly_rates (period,site,pay_percent,updated_at,updated_by) VALUES (?,?,?,?,?)
      ON CONFLICT(period,site) DO UPDATE SET pay_percent=excluded.pay_percent,updated_at=excluded.updated_at,updated_by=excluded.updated_by`
        ).run(month, site, rate, now(), actorId);
      billing.audit(db, actorId, 'billing.gpt.rate', 'gpt_month', month, {
        site,
        previous: before?.pay_percent ?? null,
        pay_percent: rate,
      });
      return rates(db, month);
    })
    .immediate();
}
function confirmPayments(db, actorId, input) {
  const month = gpt.period(input.period);
  const rows = input.items;
  if (!input.period || !Array.isArray(rows) || !rows.length || rows.length > 5000) throw new Error('请提供本账期的有效记录');
  const seen = new Set();
  return db
    .transaction(() => {
      // An interrupted request may have been submitted before the usage response arrived.
      const lookup = db.prepare(`SELECT c.id AS call_id,c.authorization_id,q.paid_micro,c.provider_request_id
      FROM cost_calls c JOIN gpt_operations o ON o.authorization_id=c.authorization_id
      LEFT JOIN gpt_call_charges q ON q.call_id=c.id
      WHERE c.id=? AND o.period=? AND c.provider='linkcredit'`);
      const change = db.prepare(`INSERT INTO gpt_call_charges (call_id,authorization_id,paid_micro,confirmed_by,confirmed_at)
      VALUES (?,?,?,?,?) ON CONFLICT(call_id) DO UPDATE SET
      paid_micro=excluded.paid_micro, confirmed_by=excluded.confirmed_by, confirmed_at=excluded.confirmed_at`);
      const at = now();
      let count = 0;
      for (const item of rows) {
        const charge = lookup.get(String(item.call_id || ''), month);
        if (!charge || seen.has(charge.call_id) || (charge.provider_request_id || '') !== (item.provider_request_id || ''))
          throw new Error('账期、供应商请求编号或调用记录不匹配');
        seen.add(charge.call_id);
        const value = gpt.yuanMicro(item.paid_yuan);
        if (charge.paid_micro === value) continue;
        if (charge.paid_micro !== (item.previous_yuan == null ? null : gpt.yuanMicro(item.previous_yuan)))
          throw new Error('实扣金额已更新，请刷新后核对');
        change.run(charge.call_id, charge.authorization_id, value, actorId, at);
        require('./gptTrialService').stopIfSpent(db, charge.authorization_id);
        billing.audit(db, actorId, 'billing.gpt.payment', 'gpt_call', charge.call_id, {
          period: month,
          previous_micro: charge.paid_micro,
          paid_micro: value,
        });
        count++;
      }
      return { count, period: month };
    })
    .immediate();
}

function overview(db, input) {
  const month = gpt.period(input.period);
  const bands = rates(db, month);
  const people = db
    .prepare(
      `SELECT u.id,a.user_id,u.username,u.display_name,u.is_active,tm.tenant_id,t.name tenant_name,
    a.period,a.total_recharged_micro,a.frozen_micro,a.total_consumed_micro,a.balance_micro,a.updated_at
    FROM users u LEFT JOIN tenant_memberships tm ON tm.user_id=u.id LEFT JOIN tenants t ON t.id=tm.tenant_id
    LEFT JOIN gpt_monthly_accounts a ON a.user_id=u.id AND a.period=(SELECT MAX(x.period)
      FROM gpt_monthly_accounts x WHERE x.user_id=u.id AND x.period<=?)
    ORDER BY u.id`
    )
    .all(month);
  const trialsByUser = new Map();
  if (month === gpt.periodAt()) {
    for (const grant of require('./gptTrialService').grants(db)) {
      if (!trialsByUser.has(grant.user_id)) trialsByUser.set(grant.user_id, []);
      trialsByUser.get(grant.user_id).push(grant);
    }
  }
  const entries = new Map(
    people.map(row => {
      const account = row.period ? gpt.summary(gpt.asAccount(row, month)) : {};
      return [
        row.id,
        {
          id: row.id,
          username: row.username,
          display_name: row.display_name,
          tenant_id: row.tenant_id,
          tenant_name: row.tenant_name,
          active: !!row.is_active,
          ...(trialsByUser.has(row.id) ? { trials: trialsByUser.get(row.id) } : {}),
          monthly_credits: account.monthly_credits || 0,
          available: account.available || 0,
          frozen: account.frozen || 0,
          used: account.total_consumed || 0,
          calls: 0,
          total_tokens: 0,
          confirmed: 0,
          unpriced: 0,
          cost_micro: 0,
          list_micro: 0,
        },
      ];
    })
  );
  const fields = tokens.map(key => `COALESCE(json_extract(q.usage_json,'$.${key}'),0)`).join('+');
  // Round every attempt exactly like the statement view, before summing.
  const factor = `CASE WHEN o.engine='Engine-9-1' AND o.period<='2027-01' THEN 70
    ${bands.map(() => 'WHEN o.site=? THEN ?').join(' ')} END`;
  const grouped = db
    .prepare(
      `SELECT o.user_id,o.site,o.engine,COUNT(*) AS calls,
    COALESCE(SUM(${fields}),0) AS token_count,
    COUNT(q.paid_micro) AS confirmed,
    COALESCE(SUM(q.paid_micro),0) AS paid, COALESCE(SUM(q.list_micro),0) AS gross,
    COALESCE(SUM(CASE WHEN q.paid_micro IS NULL THEN
      CAST((q.list_micro * (${factor}) + 50) / 100 AS INTEGER) ELSE 0 END),0) AS estimate,
    SUM(CASE WHEN q.paid_micro IS NULL AND q.list_micro IS NULL AND c.status!='failed' THEN 1 ELSE 0 END) AS unpriced
    FROM gpt_operations o JOIN cost_calls c ON c.authorization_id=o.authorization_id
    LEFT JOIN gpt_call_charges q ON q.call_id=c.id WHERE o.period=? GROUP BY o.user_id,o.site,o.engine`
    )
    .all(...bands.flatMap(rate => [rate.site, rate.pay_percent]), month);
  for (const group of grouped) {
    const item = entries.get(group.user_id);
    if (!item) continue;
    item.calls += group.calls;
    item.total_tokens += group.token_count;
    item.unpriced += group.unpriced;
    item.confirmed += group.confirmed;
    item.list_micro += group.gross;
    item.cost_micro += group.paid + group.estimate;
  }
  return {
    period: month,
    current_period: gpt.periodAt(),
    points_per_yuan: pointsPerYuan,
    rates: bands,
    items: [...entries.values()].map(({ list_micro, cost_micro, ...row }) => ({
      ...row,
      list_yuan: yuan(list_micro),
      cost_yuan: row.unpriced ? null : yuan(cost_micro),
    })),
  };
}

function details(db, input, { self = null, exportAll = false } = {}) {
  const month = gpt.period(input.period);
  const conditions = ['o.period=?'],
    params = [month];
  // Bound both sides of the left join so new submissions cannot shift CSV pages.
  let attemptLimit = '';
  if (exportAll) {
    const cutoff = db
      .prepare(
        `SELECT COALESCE(MAX(rowid),0) AS operation,
      (SELECT COALESCE(MAX(rowid),0) FROM cost_calls) AS attempt FROM gpt_operations`
      )
      .get();
    attemptLimit = ' AND c.rowid<=?';
    params.unshift(cutoff.attempt);
    conditions.push('o.rowid<=?');
    params.push(cutoff.operation);
  }
  const userId = self || Number(input.user_id || 0);
  if (input.user_id && (!Number.isSafeInteger(userId) || userId < 1)) throw new Error('成员编号无效');
  if (userId) {
    conditions.push('o.user_id=?');
    params.push(userId);
  }
  const models = exportAll
    ? []
    : db
        .prepare(
          `SELECT DISTINCT o.engine FROM gpt_operations o
    WHERE ${conditions.join(' AND ')} ORDER BY o.engine`
        )
        .all(...params)
        .map(({ engine }) => ({ engine, model: link.displayName(engine) || engine }));
  if (input.model) {
    conditions.push('o.engine=?');
    params.push(String(input.model));
  }
  if (input.drama_id) {
    conditions.push('COALESCE(a.drama_id,0)=?');
    params.push(Number(input.drama_id));
  }
  if (input.keyword) {
    const term = String(input.keyword).trim().slice(0, 140).toLowerCase();
    conditions.push(
      `instr(lower(COALESCE(a.project_title_snapshot,'') || ' ' || COALESCE(c.provider_request_id,'') || ' ' || o.engine || ' ' || a.idempotency_key),?)>0`
    );
    params.push(term);
  }
  const from = `FROM gpt_operations o JOIN billing_transactions a ON a.id=o.authorization_id
    LEFT JOIN cost_calls c ON c.authorization_id=o.authorization_id${attemptLimit}
    LEFT JOIN gpt_call_charges q ON q.call_id=c.id
    LEFT JOIN billing_usage_logs l ON l.authorization_id=o.authorization_id
    LEFT JOIN billing_reconciliation_cases rc ON rc.authorization_id=o.authorization_id
    WHERE ${conditions.join(' AND ')}`;
  const page = Math.min(1000000, Math.max(1, Math.trunc(Number(input.page)) || 1));
  const size = Math.min(100, Math.max(1, Math.trunc(Number(input.page_size)) || 20));
  const bands = self ? [] : rates(db, month);
  const query = `SELECT o.*, a.idempotency_key, a.drama_id,a.project_title_snapshot,a.snapshot_json,a.amount_micro,
    c.id call_id,c.submitted_at,c.status call_status,c.provider_request_id,c.attempt,c.connection_id,
    q.raw_usage_json,q.usage_json,q.manual_usage,q.paid_micro,q.list_micro,q.confirmed_at,
    l.charged_micro,l.usage_json settled_usage,rc.status reconciliation_status,
    EXISTS(SELECT 1 FROM billing_transactions t WHERE t.authorization_id=a.id AND t.type='void') AS released,
    (SELECT p.id FROM cost_calls p WHERE p.authorization_id=a.id ORDER BY p.attempt,p.id LIMIT 1) first_call
    ${from} ORDER BY o.created_at DESC, o.authorization_id, c.attempt,c.id`;
  function present(row) {
    const snap = JSON.parse(row.snapshot_json);
    const first = row.first_call === row.call_id;
    const status =
      row.charged_micro != null
        ? 'settled'
        : row.released
          ? 'released'
          : row.reconciliation_status === 'pending'
            ? 'pending'
            : 'reserved';
    const usage = row.usage_json ? JSON.parse(row.usage_json) : null;
    const item = {
      user_id: row.user_id,
      engine: row.engine,
      model: link.displayName(row.engine) || row.engine,
      project: row.project_title_snapshot,
      drama_id: row.drama_id,
      time: row.submitted_at || row.created_at,
      status,
      usage,
      manual_usage: !!row.manual_usage,
      total_tokens: usage ? tokens.reduce((n, m) => n + usage[m], 0) : null,
      charged: first && row.charged_micro != null ? row.charged_micro / pointScale : null,
      frozen: first && ['pending', 'reserved'].includes(status) ? row.amount_micro / pointScale : 0,
    };
    if (self) return item;
    const pay = discount(month, row.engine, bands.find(b => b.site === row.site).pay_percent);
    return {
      ...item,
      user_name: snap.cost_attribution?.user_name || '',
      tenant_id: snap.tenant_id,
      site: siteName(row.site),
      config_id: snap.linkcredit.config_id,
      connection_id: row.connection_id,
      call_id: row.call_id,
      attempt: row.attempt,
      authorization_id: row.authorization_id,
      request_id: row.idempotency_key,
      call_status: row.call_status,
      provider_request_id: row.provider_request_id,
      reported_usage: JSON.parse(row.raw_usage_json || 'null'),
      settled_usage: first ? JSON.parse(row.settled_usage || 'null') : null,
      list_yuan: yuan(row.list_micro),
      pay_percent: pay,
      estimated_yuan: row.list_micro == null ? null : yuan(percent(row.list_micro, pay)),
      paid_yuan: yuan(row.paid_micro),
      confirmed_at: row.confirmed_at,
      prices: snap.rates.map(r => ({
        meter: r.meter,
        price_book_id: r.price_book_id,
        unit_yuan: yuan(r.is_free ? 0 : r.unit_price_micro),
        size: r.unit_size,
      })),
    };
  }
  if (exportAll) {
    // A slow CSV download must not hold a live iterator on the writer.
    const pageQuery = db.prepare(query + ' LIMIT 250 OFFSET ?');
    function* rows() {
      let offset = 0;
      while (true) {
        const batch = pageQuery.all(...params, offset);
        yield* batch;
        if (batch.length < 250) return;
        offset += batch.length;
      }
    }
    return { period: month, rows: rows(), present };
  }
  const total = db.prepare('SELECT COUNT(*) n ' + from).get(...params).n;
  const items = db
    .prepare(query + ' LIMIT ? OFFSET ?')
    .all(...params, size, (page - 1) * size)
    .map(present);
  return {
    period: month,
    current_period: gpt.periodAt(),
    page,
    page_size: size,
    total,
    items,
    models,
    ...(userId ? { account: gpt.currentAccount(db, userId, month) } : {}),
  };
}

const dateTime = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});
function csvLine(fields) {
  return (
    fields
      .map(value => {
        const str = String(value ?? '');
        return '"' + (/^[\s\u0000-\u001f]*[=+@-]/.test(str) ? "'" : '') + str.replaceAll('"', '""') + '"';
      })
      .join(',') + '\r\n'
  );
}
function csv(db, input) {
  const { period, rows, present } = details(db, input, { exportAll: true });
  function* output() {
    yield '\uFEFF' +
      csvLine([
        '账期',
        '提交时间（北京时间）',
        '成员编号',
        '成员',
        '项目组编号',
        '项目编号',
        '项目',
        '站点',
        '连接编号',
        '配置编号',
        '模型',
        '引擎',
        '文本输入 token',
        '图片输入 token',
        '缓存 token',
        '输出 token',
        '合计 token',
        '该次刊例价（元）',
        '支付比例',
        '预计采购（元）',
        '账单实扣（元）',
        '整单扣分（首行）',
        '平台状态',
        '供应商状态',
        '调用编号',
        '供应商请求编号',
        '平台业务请求编号',
        '预授权编号',
        '计价快照（人民币元）',
        '供应商用量',
        '结算用量（首行）',
        '用量来源',
      ]);
    const labels = { settled: '已结算', pending: '待对账', reserved: '冻结中', released: '已释放' };
    for (const row of rows) {
      const r = present(row);
      yield csvLine([
        period,
        dateTime.format(new Date(r.time)),
        r.user_id,
        r.user_name,
        r.tenant_id,
        r.drama_id,
        r.project,
        r.site,
        r.connection_id,
        r.config_id,
        r.model,
        r.engine,
        ...tokens.map(m => r.usage?.[m]),
        r.total_tokens,
        r.list_yuan,
        r.pay_percent + '%',
        r.estimated_yuan,
        r.paid_yuan,
        r.charged,
        labels[r.status],
        r.call_status,
        r.call_id,
        r.provider_request_id,
        r.request_id,
        r.authorization_id,
        JSON.stringify(r.prices),
        JSON.stringify(r.reported_usage),
        JSON.stringify(r.settled_usage),
        r.manual_usage ? '对账补录' : r.usage ? '供应商' : '',
      ]);
    }
  }
  return { period, output: output() };
}
module.exports = { overview, details, confirmPayments, setRate, csv };
