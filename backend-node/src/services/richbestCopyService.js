'use strict';

const configs = require('./aiConfigService');
const assets = require('./richbestVideoAssets');
const tenants = require('./tenantService');
const registration = require('./richbestVideoRegistration');
const billing = require('./billingService');
const path = require('node:path');
const running = new WeakSet();
const now = () => new Date().toISOString();
const invalid = '素材、项目组权限或目标渠道已变化';
const validId = n => Number.isSafeInteger(n) && n > 0;

function check(db, batch, id) {
  const { tenant_id: tenant, config_id: config, target_id: targetId } = batch;
  const source = db.prepare(`SELECT b.* FROM external_asset_bindings b JOIN users u ON u.id=b.owner_user_id
    WHERE b.id=? AND b.tenant_id=? AND b.status='active' AND b.stale_at IS NULL AND u.is_active=1
    AND b.provider='richbest_asset_v3' AND b.resource_type IN ('asset','character')`).get(id, tenant);
  if (!source?.source_fingerprint || tenants.tenantForUser(db, source.owner_user_id)?.id !== tenant)
    throw new Error(invalid);
  const video = configs.listConfigs(db, 'video', { tenant_id: tenant }).find(c => c.id === config);
  if (!video?.is_active || !video.model.some(m => assets.applies(video, m))) throw new Error(invalid);
  const target = assets.targetFor(db, video, tenant);
  if (!target || target.id !== targetId || target.id === source.ai_config_id) throw new Error(invalid);
  return { source, target, scope: registration.scopeHash(target, tenant, source.owner_user_id) };
}

function view(db, key) {
  const batch = db.prepare('SELECT * FROM richbest_copy_batches WHERE request_key=?').get(key);
  if (!batch) throw new Error('复制批次不存在');
  return { ...batch, items: db.prepare('SELECT binding_id,state FROM richbest_copy_items WHERE request_key=? ORDER BY binding_id').all(key) };
}

function create(db, actor, body) {
  const { idempotency_key: key, binding_ids: ids, tenant_id, config_id, target_id } = body;
  if (typeof key !== 'string' || !/^[a-zA-Z0-9_-]{8,100}$/.test(key) ||
      ![tenant_id,config_id,target_id].every(validId) || !Array.isArray(ids) || !ids.length ||
      ids.length > 250 || !ids.every(validId) || new Set(ids).size !== ids.length) throw new Error('复制范围无效');
  return db.transaction(() => {
    const batch = { actor_id:actor,tenant_id,config_id,target_id };
    if (db.prepare('SELECT 1 FROM richbest_copy_batches WHERE request_key=?').get(key)) {
      const prior = view(db,key);
      if (Object.keys(batch).some(k => prior[k] !== batch[k]) ||
          prior.items.length !== ids.length || prior.items.some(i => !ids.includes(i.binding_id))) throw new Error('幂等键已用于其他范围');
      return prior;
    }
    db.prepare('INSERT INTO richbest_copy_batches(request_key,actor_id,tenant_id,config_id,target_id,created_at) VALUES(?,?,?,?,?,?)')
      .run(key,actor,tenant_id,config_id,target_id,now());
    for (const id of ids) {
      const {source,scope} = check(db,batch,id);
      db.prepare('INSERT INTO richbest_copy_items(request_key,binding_id,owner_id,fingerprint,scope_hash,updated_at) VALUES(?,?,?,?,?,?)')
        .run(key,id,source.owner_user_id,source.source_fingerprint,scope,now());
    }
    billing.audit(db,actor,'admin.richbest_asset.copy','richbest_copy_batches',key,{...batch,ids,reason:body.reason});
    return view(db,key);
  }).immediate();
}

async function drain(db, cfg) {
  const root = path.resolve(cfg.storage?.local_path || './data/storage');
  while (db.open) {
    const item = db.prepare(`SELECT * FROM richbest_copy_items JOIN richbest_copy_batches USING(request_key)
      WHERE state='pending' ORDER BY created_at,binding_id LIMIT 1`).get();
    if (!item) return;
    const guard = () => {
      if (!db.prepare("SELECT 1 FROM users WHERE id=? AND is_active=1 AND role='admin' AND console_access=1").get(item.actor_id))
        throw new Error(invalid);
      const {source,target,scope} = check(db,item,item.binding_id);
      if (source.owner_user_id !== item.owner_id || source.source_fingerprint !== item.fingerprint ||
          scope !== item.scope_hash) throw new Error(invalid);
      return target;
    };
    let state = 'blocked';
    try {
      await registration.copyApprovedAsset(db,root,item,guard);
      guard();
      state = 'active';
    } catch {
      if (!db.open) return;
      const copy = registration.lookup(db,item.scope_hash,{id:item.binding_id,source_fingerprint:item.fingerprint});
      if (copy && ['uploading','registering','processing'].includes(copy.state)) state = 'reconciling';
    }
    db.prepare('UPDATE richbest_copy_items SET state=?,updated_at=? WHERE request_key=? AND binding_id=?')
      .run(state,now(),item.request_key,item.binding_id);
  }
}

function dispatch(db, log, cfg) {
  if (running.has(db) || !db.prepare("SELECT 1 FROM sqlite_master WHERE name='richbest_copy_batches'").get()) return;
  running.add(db);
  setImmediate(() => drain(db,cfg).catch(() => log.error('Star Proxy 素材复制队列暂停')).finally(() => running.delete(db)));
}

module.exports = { create, view, dispatch };
