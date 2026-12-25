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

function preflight(db, config, tenantId, ownerId, dramaId, refs) {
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
  for (const url of urls) resolvePrivate(db, config, tenantId, ownerId, url, plan);
  return [...plan.values()];
}

module.exports = { applies, isDoubaoAlias, preflight, resolvePrivate, targetFor };
