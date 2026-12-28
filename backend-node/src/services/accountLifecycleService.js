const auth = require('./authService');
const billing = require('./billingService');

const transitions = {
  disable: ['active'],
  enable: ['disabled'],
  archive: ['active', 'disabled'],
  restore: ['archived'],
};

function changeAccount(db, actorId, kind, id, input) {
  const user = kind === 'user';
  const { action, expected_state: expected, idempotency_key: key } = input;
  const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
  if (!Number.isSafeInteger(id) || id < 1 || !['user', 'customer_organization'].includes(kind)) throw new Error('无效的账户');
  if (input.confirm !== true || !reason || reason.length > 200) throw new Error('请确认操作并填写 1 至 200 字的原因');
  if (typeof key !== 'string' || !/^[\w-]{1,100}$/.test(key)) throw new Error('无效的操作编号');
  if (typeof action !== 'string' || !Object.hasOwn(transitions, action) ||
    (!user && !['archive', 'restore'].includes(action))) throw new Error('不支持的账户操作');
  const auditAction = kind + '.' + action;
  return db.transaction(() => {
    // A delayed retry must not undo a later restore, even after a restart.
    const prior = db.prepare(`SELECT action,target_id,detail_json FROM billing_audit_logs
      WHERE actor_user_id=? AND action IN ('user.disable','user.enable','user.archive','user.restore',
        'customer_organization.archive','customer_organization.restore')
      AND json_extract(detail_json,'$.idempotency_key')=? LIMIT 1`).get(actorId, key);
    if (prior) {
      if (prior.action !== auditAction || prior.target_id !== String(id) || JSON.parse(prior.detail_json).reason !== reason) {
        throw new Error('操作编号已使用，请刷新后重试');
      }
      return { id, action, replayed: true };
    }
    const row = user
      ? db.prepare('SELECT is_active,archived_at FROM users WHERE id=?').get(id)
      : db.prepare('SELECT status,archived_at FROM customer_organizations WHERE id=?').get(id);
    if (!row) throw new Error('账户不存在');
    const before = row.archived_at ? 'archived' : user ? (row.is_active ? 'active' : 'disabled') : row.status;
    if (expected !== before || !transitions[action].includes(before)) throw new Error('状态已变化，请刷新后重试');
    const at = new Date().toISOString();
    const archivedAt = action === 'archive' ? at : null;
    // Restoration never grants login or resumes shared spending on its own.
    const after = archivedAt ? 'archived' : action === 'enable' ? 'active' : 'disabled';
    if (user) {
      auth.updateUser(db, id, { is_active: after === 'active' }, actorId, { restore: action === 'restore' });
      db.prepare('UPDATE users SET archived_at=? WHERE id=?').run(archivedAt, id);
    } else {
      db.prepare("UPDATE customer_organizations SET archived_at=?,status='disabled',updated_at=? WHERE id=?")
        .run(archivedAt, at, id);
    }
    billing.audit(db, actorId, auditAction, kind, id, { before, after, reason, result: 'success', idempotency_key: key });
    return { id, action, state: after };
  }).immediate();
}

module.exports = { changeAccount };
