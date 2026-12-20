'use strict';

const context = require('./billingRequestContext');

// Only the new JSON submission protocol participates. Existing video workers
// have their own provider-task recovery and authorization lifecycles.
function start(db, input, beginCostCall) {
  const operation = context.current()?.submission_key?.[2];
  const id = input.authorization_id;
  if (!operation || !id || !['image', 'text'].includes(input.service_type)) return { id: beginCostCall() };
  // A rejected duplicate is not another supplier call in the cost ledger.
  const costId = db.transaction(() => {
    const claim = db.prepare("INSERT INTO submission_dispatches(authorization_id,operation_id,outcome) VALUES (?,?,'sending') ON CONFLICT DO NOTHING")
      .run(id, operation);
    if (!claim.changes) throw new Error('该阶段已提交，请查询原任务');
    return beginCostCall();
  }).immediate();
  function dispatch(result, evidence) {
    const status = Number(result?.status ?? result?.statusCode);
    const uncertain = !result || result.ambiguous || status >= 500 || status === 408 || evidence.status === 'unknown';
    const outcome = uncertain ? 'unknown' : evidence.status === 'failed' ? 'declined' : 'answered';
    db.prepare('UPDATE submission_dispatches SET outcome=?,provider_request_id=? WHERE authorization_id=?')
      .run(outcome, evidence.provider_request_id || null, id);
    if (uncertain) reconcile(db, id, evidence.provider_request_id);
    return uncertain;
  }
  return { id: costId, dispatch };
}

function reconcile(db, id, providerId) {
  const billing = require('./billingService');
  const user = db.prepare("SELECT user_id AS id FROM billing_transactions WHERE id=? AND type='authorization'").get(id);
  if (user) billing.markPendingReconciliation(db, user, id, {
    provider_request_id: providerId, reason: '供应商调用结果未确认，保留预授权待核对，未重复发起调用',
  });
}

function awaitingConfirmation(db, id) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='submission_dispatches'").get()) return false;
  return !!db.prepare("SELECT 1 FROM submission_dispatches WHERE authorization_id=? AND outcome IN ('sending','unknown')").get(id);
}

// Never associate a user-supplied operation ID from another account with this task.
function waitingForTask(db, taskId) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='submission_dispatches'").get()) return false;
  return !!db.prepare(`SELECT 1 FROM submission_receipts r
    JOIN submission_dispatches d ON d.operation_id = r.operation_id
    JOIN billing_transactions a ON a.id=d.authorization_id AND a.user_id=r.owner_user_id
    JOIN billing_reconciliation_cases c ON c.authorization_id=a.id AND c.status='pending'
    WHERE r.task_id=? AND d.outcome IN ('sending','unknown') LIMIT 1`).get(taskId);
}

function recover(db) {
  const rows = db.prepare("SELECT d.* FROM submission_dispatches d WHERE d.outcome != 'declined' AND NOT EXISTS (SELECT 1 FROM billing_transactions t WHERE t.authorization_id=d.authorization_id AND t.type IN ('settlement','void')) AND NOT EXISTS (SELECT 1 FROM billing_reconciliation_cases c WHERE c.authorization_id=d.authorization_id)").all();
  db.transaction(() => {
    for (const row of rows) {
      db.prepare("UPDATE submission_dispatches SET outcome='unknown' WHERE authorization_id=?").run(row.authorization_id);
      reconcile(db, row.authorization_id, row.provider_request_id);
    }
  })();
}

module.exports = { start, awaitingConfirmation, recover, waitingForTask };
