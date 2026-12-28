'use strict';

// Private identifiers belong to a credential, not just to a provider or project.
// Only the six Doubao aliases use this contract. Dreamina and direct Ark retain
// their original asset resolution paths.
function isDoubaoAlias(model) {
  return /^doubao-seedance-(?:2\.0(?:-fast|-mini)?|2\.5(?:-flash)?|2\.6(?:-flash)?)$/.test(model);
}

function applies(config, model) {
  return config?.provider === 'richbest' && isDoubaoAlias(model);
}

function sameChannel(a, b) {
  const key = row => String(row?.api_key || '').trim().replace(/^Bearer\s+/i, '').trim();
  if (!a?.is_active || !key(a) || key(a) !== key(b)) return false;
  try { return new URL(a.base_url).origin === new URL(b.base_url).origin; }
  catch { return false; }
}

function targetFor(db, config, tenantId) {
  const rows = db.prepare(`SELECT c.id FROM tenant_sd2_config_bindings b
    JOIN ai_service_configs c ON c.id=b.ai_config_id
    WHERE b.tenant_id=? AND b.is_active=1 AND c.is_active=1 AND c.deleted_at IS NULL
      AND c.service_type='jimeng2_character_auth' AND c.provider='richbest_asset_v3'
      AND (c.owner_tenant_id IS NULL OR c.owner_tenant_id=b.tenant_id)
    ORDER BY c.is_default DESC,c.priority DESC,c.id`).all(tenantId);
  for (const { id } of rows) {
    const target = require('./aiConfigService').getConfig(db, id);
    if (sameChannel(target, config)) return target;
  }
  return null;
}

function resolvePrivate(db, config, tenantId, ownerId, url, plan = null) {
  const value = String(url || '').trim();
  if (!/^asset:\/\//i.test(value)) return url;
  const mismatch = () => new Error('该私有素材未在当前 Star Proxy 视频渠道完成认证。请切回原渠道，或为当前渠道配置同一账号的素材服务并重新登记。');
  if (!tenantId || !ownerId || !/^asset:\/\/[^\s/?#]+$/.test(value)) throw mismatch();
  const rows = db.prepare(`SELECT id,ai_config_id,resource_type,resource_id,asset_type,source_fingerprint FROM external_asset_bindings
    WHERE tenant_id=? AND owner_user_id=? AND remote_asset_id=? AND provider='richbest_asset_v3'
      AND status='active' AND stale_at IS NULL LIMIT 2`).all(tenantId, ownerId, value.slice(8));
  if (rows.length !== 1) throw mismatch();
  const source = rows[0];
  const matches = row => {
    const binding = require('./aiConfigService').getConfig(db, row.ai_config_id);
    return binding?.provider === 'richbest_asset_v3' &&
      (!binding.owner_tenant_id || binding.owner_tenant_id === tenantId) && sameChannel(binding, config);
  };
  if (matches(source)) return value;
  // Prefer previously certified copies, including manual registrations.
  if (!source.source_fingerprint) throw mismatch();
  const copies = db.prepare(`SELECT ai_config_id,remote_asset_id FROM external_asset_bindings
    WHERE tenant_id=? AND owner_user_id=? AND resource_type=? AND resource_id=? AND asset_type=?
      AND source_fingerprint=? AND provider='richbest_asset_v3' AND status='active'
      AND stale_at IS NULL AND remote_asset_id IS NOT NULL ORDER BY id DESC`)
    .all(tenantId, ownerId, source.resource_type, source.resource_id, source.asset_type, source.source_fingerprint);
  const copy = copies.find(matches);
  if (copy?.remote_asset_id) return 'asset://' + copy.remote_asset_id;
  const target = targetFor(db, config, tenantId);
  if (!target || !['asset', 'character'].includes(source.resource_type)) throw mismatch();
  const registration = require('./richbestVideoRegistration');
  const scope = registration.scopeHash(target, tenantId, ownerId);
  const registered = registration.lookup(db, scope, source);
  if (registered?.state === 'active' && registered.remote_asset_id) return 'asset://' + registered.remote_asset_id;
  if (!plan) throw mismatch();
  plan.set(source.id, { id: source.id, fingerprint: source.source_fingerprint, target: target.id, scope });
  return value;
}

// Collaboration grants use of an exact project asset, never a remote ID or
// another member's credential. Both groups must already share the service.
function projectBinding(db, config, tenantId, userId, dramaId, ref) {
  const denied = () => new Error('该协作项目的私有素材权限或认证已变化，请刷新分镜并核对素材与当前渠道。');
  const access = require('./projectAccessService').access(db, dramaId, userId);
  if (!access?.collaboration_enabled || !access.can_edit ||
      require('./tenantService').tenantForUser(db, userId)?.id !== tenantId ||
      !/^asset:\/\/[^\s/?#]+$/.test(ref.url)) throw denied();
  const rows = db.prepare(`SELECT b.id,b.ai_config_id,b.source_fingerprint,a.seedance2_asset
    FROM assets a JOIN external_asset_bindings b ON b.resource_id=a.id AND b.resource_type='asset'
      AND b.owner_user_id=a.owner_user_id AND b.local_asset_id=a.id AND b.source_local_path=a.local_path
    JOIN tenant_sd2_config_bindings t ON t.tenant_id=b.tenant_id AND t.ai_config_id=b.ai_config_id AND t.is_active=1
    JOIN tenant_sd2_config_bindings r ON r.tenant_id=? AND r.ai_config_id=b.ai_config_id AND r.is_active=1
    JOIN ai_service_configs c ON c.id=b.ai_config_id AND c.service_type='jimeng2_character_auth'
      AND c.provider=b.provider AND (c.owner_tenant_id IS NULL OR (c.owner_tenant_id=t.tenant_id AND t.tenant_id=r.tenant_id))
    JOIN users u ON u.id=b.owner_user_id AND u.is_active=1
    WHERE a.id=? AND a.drama_id=? AND a.type=? AND a.deleted_at IS NULL
      AND b.provider='richbest_asset_v3' AND b.status='active' AND b.stale_at IS NULL
      AND b.remote_asset_id=? LIMIT 2`)
    .all(tenantId, ref.assetId, dramaId, ref.kind, ref.url.slice(8));
  if (rows.length !== 1) throw denied();
  const binding = rows[0];
  if (!sameChannel(require('./aiConfigService').getConfig(db, binding.ai_config_id), config)) throw denied();
  let cert;
  try { cert = JSON.parse(binding.seedance2_asset); } catch { throw denied(); }
  if (cert?.status !== 'active' || cert.sd2_provider !== 'richbest_asset_v3' ||
      cert.asset_url !== ref.url || !cert.source_fingerprint || cert.source_fingerprint !== binding.source_fingerprint) throw denied();
  return binding.id;
}

// Only new Omni jobs carry server-created pins. Recheck them after any queue
// delay, including registration of the submitter's own cross-channel assets.
function resolveForSubmission(db, config, generationId, references) {
  const job = db.prepare(`SELECT v.tenant_id,v.owner_user_id,v.drama_id,j.request_snapshot_json
    FROM video_generations v LEFT JOIN omni_video_jobs j ON j.video_generation_id=v.id AND j.owner_user_id=v.owner_user_id
    WHERE v.id=?`).get(generationId);
  let snapshot;
  try { snapshot = JSON.parse(job?.request_snapshot_json || '{}'); } catch { /* historical owner-only lookup */ }
  const shared = new Set();
  for (const pin of snapshot?.project_asset_bindings_v1 || []) {
    const asset = snapshot.assets.find(a => a.asset_id === pin.assetId && a.send_to_model && a.strategy === 'sd2_library_asset');
    const ref = { assetId: pin.assetId, kind: asset?.type, url: asset?.model_url };
    if (!asset || projectBinding(db, config, job.tenant_id, job.owner_user_id, job.drama_id, ref) !== pin.bindingId) {
      throw new Error('协作素材认证已更新，请刷新分镜后重试');
    }
    shared.add(ref.kind + ':' + ref.url);
  }
  for (const ref of references) {
    if (shared.has(ref.kind + ':' + ref.url)) continue;
    ref.url = resolvePrivate(db, config, job?.tenant_id, job?.owner_user_id, ref.url);
  }
}

function preflight(db, config, tenantId, ownerId, dramaId, refs, projectPins = null) {
  if (!refs.length) return;
  // Mirror character substitution before authorization, including saved local paths.
  const urls = refs.map(ref => ref.url);
  if (dramaId && process.env.SD2_DISABLE_ASSET_INJECT !== '1') {
    const images = refs.filter(r => r.kind === 'image');
    const result = require('./videoClient').applySeedance2CertifiedAssetUrlsToVideoOpts(db, null, {
      drama_id: dramaId, reference_urls: images.map(r => r.url),
    });
    let index = 0;
    refs.forEach((ref, i) => { if (ref.kind === 'image') urls[i] = result.reference_urls[index++]; });
  }
  const plan = new Map();
  urls.forEach((url, i) => {
    const { asset, kind } = refs[i];
    if (projectPins && asset?.id && asset.owner_user_id && asset.owner_user_id !== ownerId &&
        asset.strategy === 'sd2_library_asset' && url === asset.model_url) {
      const ref = { assetId: asset.id, kind, url };
      projectPins.push({ assetId: asset.id, bindingId: projectBinding(db, config, tenantId, ownerId, dramaId, ref) });
    } else resolvePrivate(db, config, tenantId, ownerId, url, plan);
  });
  return [...plan.values()];
}

module.exports = { applies, isDoubaoAlias, preflight, resolvePrivate, resolveForSubmission, targetFor };
