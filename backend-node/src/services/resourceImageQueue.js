'use strict';

// New clients opt in through a durable submission receipt. Legacy callers
// still receive the original fully populated image_generation response.
const { createHash } = require('node:crypto');
const context = require('./billingRequestContext');
const tasks = require('./taskService');
const projects = require('./projectAccessService');
const response = require('../response');

function resourceText(db, dramaId, kind, id) {
  const baseline = require('./projectCollaborationService').captureTextBaseline(db, dramaId, { kind: kind + 's', id });
  const digest = createHash('sha256').update(JSON.stringify([...baseline])).digest('hex');
  return { baseline, digest };
}

function submit(db, cfg, log) {
  return (req, res, next) => {
    if (!req.submission || req.method !== 'POST') return next();
    const char = /^\/characters\/(\d+)\/generate-(?:four-view-)?image$/.exec(req.path);
    const scene = /^\/scenes\/(\d+)\/generate-four-view-image$/.exec(req.path);
    if (!char && !scene && req.path !== '/scenes/generate-image') return next();
    const body = req.body || {};
    const kind = char ? 'character' : 'scene';
    const id = Number(char?.[1] || scene?.[1] || body.scene_id);
    if (!Number.isSafeInteger(id) || id < 1) return response.badRequest(res, '资源编号无效');
    const target = projects.resource(db, kind + 's', id);
    if (!target?.drama_id || !projects.access(db, target.drama_id, req.auth.id)?.can_edit) {
      return response.notFound(res, '资源不存在或无权编辑');
    }
    const single = !char && !scene && (['single', 'single_image'].includes(body.mode || body.image_mode)
      || [false, 'false', 0, '0'].includes(body.use_quad_grid));
    const model = req.path.endsWith('/generate-four-view-image') ? body.model_name || body.model : body.model;
    const { key, id: operation } = req.submission;
    const drama = target.drama_id;
    const task = db.transaction(() => {
      const { digest } = resourceText(db, drama, kind, id);
      const options = JSON.stringify({ single, model, style: body.style, input_digest: digest });
      const job = tasks.createTaskFromContext(db, log, 'image_generation', kind + '_' + id);
      db.prepare('INSERT INTO resource_image_queue(task_id,operation_id,owner_user_id,tenant_id,drama_id,resource_kind,resource_id,options_json,created_at) VALUES (?,?,?,?,?,?,?,?,?)')
        .run(job.id, operation, req.auth.id, key[1], drama, kind, id, options, new Date().toISOString());
      const image = { task_id: job.id, status: 'pending' };
      const ack = { ...image, image_generation: image, message: '图片生成任务已提交' };
      // Store a usable receipt in the same transaction, including the small
      // window between committing the job and sending the HTTP response.
      db.prepare('UPDATE submission_receipts SET task_id=?,drama_id=?,status_code=200,response_json=? WHERE owner_user_id=? AND tenant_id=? AND operation_id=?')
        .run(job.id, drama, JSON.stringify({ success: true, data: ack }), ...key);
      return ack;
    }).immediate();
    enqueue(db, cfg, log, task.task_id);
    return response.success(res, task);
  };
}

function assertAllowed(db, row) {
  const user = db.prepare('SELECT * FROM users WHERE id=? AND is_active=1').get(row.owner_user_id);
  const tenant = require('./tenantService').tenantForUser(db, row.owner_user_id);
  const target = projects.resource(db, row.resource_kind + 's', row.resource_id);
  if (!user || user.must_change_password || (tenant?.id || 0) !== row.tenant_id ||
      target?.drama_id !== row.drama_id || !projects.access(db, row.drama_id, row.owner_user_id)?.can_edit) {
    throw new Error('项目权限已变更，已停止生成');
  }
  if (tasks.getTask(db, row.task_id)?.status !== 'processing') throw new Error('任务已停止');
  if (require('./submissionDispatch').waitingForTask(db, row.task_id)) {
    throw new Error('提示词请求待对账，已停止后续图片生成');
  }
  return require('./authService').publicUser(user);
}

function enqueue(db, cfg, log, id) {
  setImmediate(async () => {
    if (!db.open) return;
    try {
      const row = db.transaction(() => {
        const claimed = db.prepare('UPDATE resource_image_queue SET claimed_at=? WHERE task_id=? AND claimed_at IS NULL RETURNING *')
          .get(new Date().toISOString(), id);
        if (!claimed || tasks.getTask(db, id)?.status !== 'pending') return null;
        tasks.updateTaskStatus(db, id, 'processing', 5, '正在准备图片提示词');
        return claimed;
      }).immediate();
      if (!row) return;
      const actor = assertAllowed(db, row);
      const options = JSON.parse(row.options_json);
      const { baseline, digest } = resourceText(db, row.drama_id, row.resource_kind, row.resource_id);
      if (options.input_digest && digest !== options.input_digest) {
        throw new Error('生成前资源内容已变更，已停止任务，请核对后再生成');
      }
      const scenes = require('./sceneService');
      const generate = row.resource_kind === 'character'
        ? require('./characterLibraryService').generateCharacterFourViewImage
        : options.single ? scenes.generateSceneSingleImage : scenes.generateSceneFourViewImage;
      const result = await context.run({
        db, cfg, log, actor, tenant_id: row.tenant_id || null, drama_id: row.drama_id,
        billing_source_kind: 'project_text_generation', billing_source_id: String(row.drama_id),
        resource_image_task: id, submission_key: [actor.id, row.tenant_id, row.operation_id],
        project_text_baseline: baseline,
        check_resource_access: () => assertAllowed(db, row),
      }, () => generate(db, log, cfg, row.resource_id, options.model || undefined, options.style || undefined));
      if (!result?.ok) throw new Error(result?.error || '无法创建图片任务');
    } catch (error) {
      if (!db.open) return;
      log.error('Resource image submission failed', { task_id: id, error: error.message });
      if (['pending', 'processing'].includes(tasks.getTask(db, id)?.status)) {
        tasks.updateTaskError(db, id, response.clientMessage(error));
      }
    }
  });
}

function resume(db, cfg, log) {
  // A claimed job might already have reached a supplier. Billing recovery
  // reconciles such calls. Never dispatch them a second time on startup.
  const rows = db.prepare('SELECT task_id FROM resource_image_queue WHERE claimed_at IS NULL').all();
  for (const row of rows) enqueue(db, cfg, log, row.task_id);
}

module.exports = { submit, resume };
