'use strict';

const { createHash } = require('node:crypto');
const response = require('../response');
const context = require('../services/billingRequestContext');
const projects = require('../services/projectAccessService');

// Deliberately exclude authentication, payments, streams and multipart uploads.
// Keep in sync with the frontend's recoverable submissions (covered by contract tests).
const submissions = [
  /^\/(dramas|creative-boards|omni-video-sequences|images|videos|video-merges|omni-video-jobs|relay-generations|las-media-jobs|viral-edit-jobs)$/,
  /^\/(generation\/characters|generation\/story(?:\/append)?|characters\/batch-generate-images|scenes\/generate-image)$/,
  /^\/(omni-video-jobs\/polish-prompt|storyboards\/batch-infer-params|audio\/extract(?:\/batch)?|extract-description-from-image)$/,
  /^\/(characters|scenes|props)\/\d+\/extract-from-image$/,
  /^\/(characters\/\d+\/extract-anchors|storyboards\/\d+\/(?:regenerate-layout-description|split-by-audio))$/,
  /^\/(images|videos)\/episode\/\d+\/batch$/,
  /^\/(images\/scene|videos\/image)\/\d+$/,
  /^\/(characters|scenes)\/\d+\/generate-(image|four-view-image|prompt)$/,
  /^\/props\/\d+\/(generate|generate-prompt)$/,
  /^\/episodes\/\d+\/(storyboards|props\/extract|finalize)$/,
  /^\/images\/episode\/\d+\/backgrounds\/extract$/,
  /^\/storyboards\/\d+\/(frame-prompt|polish-prompt|universal-segment-prompt|upscale|rebuild-video-prompt)$/,
  /^\/(creative-boards\/\d+\/deliveries|omni-video-sequences\/\d+\/shots)$/,
  /^\/(tools\/[\w-]+\/runs|tool-runs\/[\w-]+\/retry)$/,
  /^\/(video-drafts\/[\w-]+\/finalize|video-upscales\/[\w-]+\/submit|omni-video-jobs\/[\w-]+\/retry(-postprocess)?)$/,
];
function supported(method, path, body) {
  if (method === 'PUT') return /^\/dramas\/\d+\/episode-edits$/.test(path) && body?.mode === 'append';
  return method === 'POST' && submissions.some(pattern => pattern.test(path));
}

function scope(req) {
  return [req.auth.id, context.current()?.tenant_id || 0];
}

function find(db, req, id) {
  return db.prepare('SELECT * FROM submission_receipts WHERE owner_user_id=? AND tenant_id=? AND operation_id=?')
    .get(...scope(req), id);
}

function accessible(db, req, row) {
  return !row.drama_id || projects.access(db, row.drama_id, req.auth.id)?.can_edit;
}

function receipt(db, row) {
  const data = { operation_id: row.operation_id, route: row.route, created_at: row.created_at };
  if (row.drama_id) data.drama_id = row.drama_id;
  if (row.task_id) {
    data.task_id = row.task_id;
    if (require('../services/submissionDispatch').waitingForTask(db, row.task_id)) data.billing_status = 'pending_reconciliation';
    data.task_status = db.prepare('SELECT status FROM async_tasks WHERE id=? AND deleted_at IS NULL').get(row.task_id)?.status;
  }
  if (row.response_json && row.status_code < 500) {
    return { ...data, state: 'recorded', status_code: row.status_code, body: JSON.parse(row.response_json) };
  }
  const late = Date.now() - Date.parse(row.created_at) > 15 * 60_000;
  return { ...data, state: row.status_code || late ? 'unconfirmed' : 'pending' };
}

function lookup(db) {
  return (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    const row = find(db, req, req.params.id);
    if (!row || !accessible(db, req, row)) return response.error(res, 404, 'RECEIPT_NOT_FOUND', '未查到可用回执');
    return response.success(res, receipt(db, row));
  };
}

function stableJson(value) {
  return JSON.stringify(value, (_, v) => v && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map(key => [key, v[key]])) : v);
}

function track(db) {
  return (req, res, next) => {
    const id = req.get('X-Client-Operation');
    if (!id || !supported(req.method, req.path, req.body) || req.is('multipart/form-data')) return next();
    if (!/^[A-Za-z0-9_-]{12,96}$/.test(id)) return response.badRequest(res, '操作编号格式错误');
    const key = [...scope(req), id];
    const hash = createHash('sha256').update(stableJson([req.method, req.originalUrl, req.body])).digest('hex');
    const dramaId = req.projectAccess?.drama_id || null;
    const inserted = db.prepare('INSERT INTO submission_receipts (owner_user_id,tenant_id,operation_id,route,request_hash,drama_id,created_at) VALUES (?,?,?,?,?,?,?) ON CONFLICT DO NOTHING')
      .run(...key, req.path, hash, dramaId, new Date().toISOString());
    res.set('Cache-Control', 'private, no-store');
    res.set('X-Client-Operation', id);
    if (!inserted.changes) {
      const row = find(db, req, id);
      if (!accessible(db, req, row)) return response.notFound(res, '操作不存在');
      if (row.request_hash !== hash) return response.error(res, 409, 'SUBMISSION_CONFLICT', '该操作编号已用于其他参数');
      const prior = receipt(db, row);
      if (prior.state === 'recorded') return res.status(prior.status_code).json(prior.body);
      return response.error(res, 409, 'SUBMISSION_UNCONFIRMED', '正在确认操作结果，请勿重复提交', prior);
    }

    // A client disconnect does not imply that the handler failed. Record the
    // response before writing to the socket, even if the peer is already gone.
    req.submission = { id, key };
    const json = res.json.bind(res);
    res.json = body => {
      const data = body?.data;
      const task = data?.task_id || data?.image_generation?.task_id || null;
      const project = req.path === '/dramas' && body?.success ? Number(data?.id) || null : null;
      const saved = JSON.stringify(body);
      // A big result can be retrieved from its history. Never duplicate arbitrary
      // multi-megabyte payloads or permit a replay just because storage was capped.
      const ambiguous = ['OPERATION_PENDING', 'OPERATION_UNCONFIRMED'].includes(body?.error?.code);
      const bounded = !ambiguous && Buffer.byteLength(saved) <= 512 * 1024 && res.statusCode < 500;
      db.prepare('UPDATE submission_receipts SET status_code=?,response_json=?,task_id=COALESCE(?,task_id),drama_id=COALESCE(drama_id,?) WHERE owner_user_id=? AND tenant_id=? AND operation_id=?')
        .run(res.statusCode, bounded ? saved : null, typeof task === 'string' ? task : null, project, ...key);
      return json(body);
    };
    // The server-side receipt, scoped to the current actor, is authoritative.
    // Do not use an arbitrary HTTP tracing ID to deduplicate paid work.
    return context.run({ ...context.current(), submission_key: key }, next);
  };
}

module.exports = { track, lookup, supported };
