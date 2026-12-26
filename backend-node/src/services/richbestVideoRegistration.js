'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { setTimeout: wait } = require('node:timers/promises');
const assets = require('./richbestVideoAssets');
const v3 = require('./richbestAssetV3Service');

const now = () => new Date().toISOString();
const changed = '素材版本、所属账号或渠道已变化，请刷新素材后重新生成';
const unknown = '素材登记结果尚未确认，已停止视频提交。请核对素材登记状态，避免重复上传';
const running = new WeakMap();

function scopeHash(target, tenant, owner) {
  return createHash('sha256').update(JSON.stringify([tenant, owner, target.id,
    new URL(target.base_url).origin, target.api_key])).digest('hex');
}

function lookup(db, scope, source) {
  return db.prepare(`SELECT * FROM richbest_video_asset_copies
    WHERE source_binding_id=? AND source_fingerprint=? AND scope_hash=?`)
    .get(source.id, source.source_fingerprint, scope);
}

function enqueue(db, generation, auth, plan) {
  if (!plan?.length) return;
  const { scope, target } = plan[0];
  if (plan.some(p => p.scope !== scope || p.target !== target)) throw new Error(changed);
  const at = now();
  db.prepare(`INSERT INTO richbest_video_asset_jobs
    (generation_id,authorization_id,scope_hash,asset_config_id,sources_json,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?)`).run(generation, auth, scope, target,
      JSON.stringify(plan.map(({ id, fingerprint }) => ({ id, fingerprint }))), at, at);
}

function pending(db, generation) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='richbest_video_asset_jobs'").get()) return null;
  return db.prepare("SELECT * FROM richbest_video_asset_jobs WHERE generation_id=? AND state='preparing'").get(generation);
}

// Only rows admitted by the HTTP routes after a successful reservation are eligible.
// A cancellation while waiting for the material service must not revive the video.
function current(db, row, job) {
  const valid = db.prepare(`SELECT 1 FROM video_generations v
    JOIN billing_transactions a ON a.id=v.billing_authorization_id AND a.user_id=v.owner_user_id
    JOIN users u ON u.id=v.owner_user_id AND u.is_active=1
    WHERE v.id=? AND v.status='processing' AND v.deleted_at IS NULL AND v.provider_task_id IS NULL
      AND v.provider_submit_started_at IS NULL AND v.ai_config_id=? AND v.tenant_id=? AND v.owner_user_id=?
      AND v.model=? AND a.type='authorization' AND a.id=?
      AND NOT EXISTS (SELECT 1 FROM billing_transactions WHERE authorization_id=a.id AND type IN ('void','settlement'))
      AND NOT EXISTS (SELECT 1 FROM billing_reconciliation_cases WHERE authorization_id=a.id)`)
    .get(row.id, row.ai_config_id, row.tenant_id, row.owner_user_id, row.model, job.authorization_id);
  if (!valid || require('./tenantService').tenantForUser(db, row.owner_user_id)?.id !== row.tenant_id) throw new Error(changed);
  const video = require('./aiConfigService').listConfigs(db, 'video', { tenant_id: row.tenant_id })
    .find(c => c.id === row.ai_config_id && c.is_active && c.model.includes(row.model));
  if (!assets.applies(video, row.model)) throw new Error(changed);
  const target = assets.targetFor(db, video, row.tenant_id);
  if (!target || target.id !== job.asset_config_id ||
      scopeHash(target, row.tenant_id, row.owner_user_id) !== job.scope_hash) throw new Error(changed);
  return target;
}

function sourceRow(db, row, entry) {
  const source = db.prepare(`SELECT * FROM external_asset_bindings
    WHERE id=? AND tenant_id=? AND owner_user_id=? AND source_fingerprint=?
      AND provider='richbest_asset_v3' AND status='active' AND stale_at IS NULL`)
    .get(entry.id, row.tenant_id, row.owner_user_id, entry.fingerprint);
  if (!source || !['asset','character'].includes(source.resource_type)) throw new Error(changed);
  return source;
}

// Upload exactly the bytes whose fingerprint was certified on the source channel.
// Do not use a remote source URL or a signed download as a fallback.
function readSource(db, root, source) {
  const character = source.resource_type === 'character';
  const item = character
    ? db.prepare(`SELECT c.*,d.owner_user_id FROM characters c JOIN dramas d ON d.id=c.drama_id
        WHERE c.id=? AND c.deleted_at IS NULL AND d.deleted_at IS NULL AND d.owner_user_id=?`)
      .get(source.resource_id, source.owner_user_id)
    : db.prepare(`SELECT a.* FROM assets a LEFT JOIN dramas d ON d.id=a.drama_id
        WHERE a.id=? AND a.deleted_at IS NULL AND (a.drama_id IS NULL OR d.deleted_at IS NULL)
          AND COALESCE(a.owner_user_id,d.owner_user_id)=?`).get(source.resource_id, source.owner_user_id);
  if (!item?.local_path || item.local_path !== source.source_local_path) throw new Error(changed);
  let file, size;
  try {
    const base = fs.realpathSync(root);
    file = fs.realpathSync(path.resolve(base, item.local_path));
    const relative = path.relative(base, file);
    const stat = fs.statSync(file);
    if (path.isAbsolute(relative) || relative.startsWith('..') || !stat.isFile() || !stat.size) throw new Error();
    size = stat.size;
  } catch { throw new Error('私有素材本地原件不可用，请恢复后再生成'); }
  const media = { ...item, type: character ? 'image' : item.type, file_size: size };
  const check = v3.validateLocalAsset(media, file);
  if (!check.ok) throw new Error(check.error);
  const bytes = fs.readFileSync(file);
  if (v3.assetTypeFor(media) !== source.asset_type || v3.sourceFingerprint(item, bytes) !== source.source_fingerprint) {
    throw new Error(changed);
  }
  return { bytes, filename: path.basename(file), mime: v3.mimeFor(file) };
}

function save(db, copy, state, fields = {}) {
  db.prepare(`UPDATE richbest_video_asset_copies SET state=?,updated_at=?,
    remote_group_id=COALESCE(?,remote_group_id),remote_asset_id=COALESCE(?,remote_asset_id),
    provider_request_id=COALESCE(?,provider_request_id)
    WHERE source_binding_id=? AND source_fingerprint=? AND scope_hash=? AND remote_name=?`)
    .run(state, now(), fields.group || null, fields.id || null, fields.requestId || null,
      copy.source_binding_id, copy.source_fingerprint, copy.scope_hash, copy.remote_name);
}

async function register(db, root, row, job, entry, approvedCopy) {
  const guard = () => {
    const target = approvedCopy ? approvedCopy() : current(db, row, job);
    sourceRow(db, row, entry);
    return target;
  };
  const target = guard();
  const ctx = v3.buildContext(db, row.owner_user_id, { row: { ...target, tenant_id: row.tenant_id } });
  const source = sourceRow(db, row, entry);
  const scope = job.scope_hash;
  let copy = lookup(db, scope, source);
  if (copy?.state === 'active') return;
  let result;
  if (!copy || copy.state === 'failed') {
    const input = readSource(db, root, source);
    const name = 'rd-video-' + randomUUID();
    const at = now();
    const claim = db.prepare(`INSERT INTO richbest_video_asset_copies
      (source_binding_id,source_fingerprint,scope_hash,state,remote_name,created_at,updated_at)
      VALUES(?,?,?,'uploading',?,?,?)
      ON CONFLICT(source_binding_id,source_fingerprint,scope_hash) DO UPDATE SET
      state='uploading',remote_name=excluded.remote_name,remote_group_id=NULL,remote_asset_id=NULL,
      provider_request_id=NULL,updated_at=excluded.updated_at WHERE state='failed'`)
      .run(source.id, source.source_fingerprint, scope, name, at, at);
    if (!claim.changes) throw new Error(unknown);
    copy = lookup(db, scope, source);
    let phase = 'verify';
    try {
      await v3.verify(ctx);
      guard();
      const group = await v3.ensureGroup(db, ctx);
      guard();
      phase = 'upload';
      const uploaded = await v3.uploadBytes(ctx, input.bytes, input.filename, input.mime);
      guard();
      phase = 'create';
      // Persist the unique remote name before POST. A lost response is reconciled
      // by name, never by silently replaying the registration.
      save(db, copy, 'registering', { group: group.remote_group_id, requestId: uploaded.requestId });
      result = await v3.createAssetWithGroupRecovery(db, ctx, group, {
        url: uploaded.url, uploadId: uploaded.uploadId, assetType: source.asset_type, name,
      }, replacement => {
        guard();
        save(db, copy, 'registering', { group: replacement.remote_group_id });
      });
    } catch (error) {
      if (!error.ambiguous || phase === 'verify') {
        save(db, copy, 'failed', { requestId: error.requestId });
        throw new Error('Star Proxy 素材登记未完成，请检查本地原件和素材账号权限');
      }
      if (phase !== 'create') throw new Error(unknown);
    }
    copy = lookup(db, scope, source);
  }
  if (copy.state === 'uploading') throw new Error(unknown);
  const deadline = Date.now() + 10 * 60 * 1000;
  while (Date.now() < deadline) {
    if (!result) {
      guard();
      result = copy.remote_asset_id
        ? await v3.getAsset(ctx, copy.remote_asset_id)
        : await v3.findAssetByName(ctx, copy.remote_group_id, copy.remote_name);
    }
    if (result?.id) {
      if (copy.remote_asset_id && copy.remote_asset_id !== result.id) throw new Error(changed);
      const status = v3.normalizeStatus(result.status);
      const failed = status === 'failed' || status === 'stale';
      save(db, copy, failed ? 'failed' : status === 'active' ? 'active' : 'processing', result);
      if (status === 'active') return;
      if (failed) throw new Error('Star Proxy 素材认证失败，请核对原件后再次提交');
      copy = lookup(db, scope, source);
    }
    result = null;
    await wait(2500);
  }
  throw new Error(unknown);
}

async function prepare(db, row, job, root) {
  if (!running.has(db)) running.set(db, new Map());
  const workers = running.get(db);
  for (const entry of JSON.parse(job.sources_json)) {
    const key = job.scope_hash + ':' + entry.id + ':' + entry.fingerprint;
    if (!workers.has(key)) {
      workers.set(key, register(db, root, row, job, entry).finally(() => workers.delete(key)));
    }
    await workers.get(key);
    sourceRow(db, row, entry);
  }
  current(db, row, job);
  return db.prepare(`UPDATE richbest_video_asset_jobs SET state='ready',updated_at=?
    WHERE generation_id=? AND state='preparing'`).run(now(), row.id).changes === 1;
}

// Pure material registration. No generation, reservation or change to the original binding.
function copyApprovedAsset(db, root, item, guard) {
  return register(db, root, {tenant_id:item.tenant_id,owner_user_id:item.owner_id},
    {scope_hash:item.scope_hash}, {id:item.binding_id,fingerprint:item.fingerprint}, guard);
}

module.exports = { copyApprovedAsset, scopeHash, lookup, pending, enqueue, prepare };
