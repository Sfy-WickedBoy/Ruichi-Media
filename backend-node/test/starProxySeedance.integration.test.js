'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { PassThrough } = require('node:stream');
const https = require('node:https');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { once } = require('node:events');
const { spawnSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { setTimeout: pause } = require('node:timers/promises');
const { modelCatalogFixture } = require('./helpers/modelCatalogFixture');

const model = 'doubao-seedance-2.6';

async function waitFor(read, timeout = 10000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const result = await read();
    if (result) return result;
    await pause(20);
  }
  assert.fail('Timed out waiting for the isolated worker');
}

// Full authenticated project requests, isolated SQLite, no supplier network.
for (const flash of ['doubao-seedance-2.5-flash', 'doubao-seedance-2.6-flash']) test(flash + ' Star Proxy Seedance HTTP admission, channel copies and persisted failure recovery', { timeout: 60000 }, async t => {
  const host = 'api.richbest.cn';
  const f = await modelCatalogFixture();
  t.after(() => f.close());
  const calls = [];
  const storage = path.join(f.root, 'storage');
  fs.mkdirSync(storage, { recursive: true });
  const original = process.env.CFG_STORAGE__LOCAL_PATH;
  process.env.CFG_STORAGE__LOCAL_PATH = storage;
  t.after(() => {
    if (original === undefined) delete process.env.CFG_STORAGE__LOCAL_PATH;
    else process.env.CFG_STORAGE__LOCAL_PATH = original;
  });
  const clip = path.join(f.root, 'offline.mp4');
  const encoded = spawnSync(require('../src/utils/ffmpegPath').getFfmpegPath(), [
    '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=1280x720:r=24:d=4',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', clip,
  ], { encoding: 'utf8', windowsHide: true });
  assert.equal(encoded.status, 0, encoded.stderr);
  const video = fs.readFileSync(clip);
  const longClip = path.join(f.root, 'long.mp4');
  const encodedLong = spawnSync(require('../src/utils/ffmpegPath').getFfmpegPath(), [
    '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=854x480:r=24:d=30',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', longClip,
  ], { encoding: 'utf8', windowsHide: true });
  assert.equal(encodedLong.status, 0, encodedLong.stderr);
  const server = http.createServer((req, res) => {
    res.setHeader('content-type', 'video/mp4');
    res.end(req.url === '/long.mp4' ? fs.readFileSync(longClip) : video);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const resultUrl = 'http://127.0.0.1:' + server.address().port + '/offline.mp4';
  t.mock.method(https, 'request', (opts, done) => {
    assert.equal(opts.hostname, host);
    assert.equal(opts.path, '/api/v3/contents/generations/tasks');
    const req = new PassThrough();
    let raw = '';
    req.on('data', buf => { raw += buf; });
    req.on('end', async () => {
      const call = { body: JSON.parse(raw), key: opts.headers['Idempotency-Key'] };
      calls.push(call);
      const res = new PassThrough();
      const accept = call.body.omni_reference_task_type === 'reference'
        && ['asset://certified-copy','asset://old-shared'].includes(call.body.content[1]?.image_url?.url)
        && !['camera_fixed', 'task_type', 'seed'].some(key => key in call.body);
      res.statusCode = accept ? 200 : 422;
      res.headers = { 'x-request-id': 'fixture-' + calls.length };
      done(res);
      if (accept) return res.end(JSON.stringify({ id: 'mock-copy', status: 'queued' }));
      res.end(JSON.stringify({ error: { code: 'fixture_rejection', message: 'offline validation only' } }));
    });
    return req;
  });
  const assetRequests = [];
  let remoteName;
  const nativeFetch = global.fetch;
  t.mock.method(global, 'fetch', (url, init) => {
    if (String(url) === 'https://' + host + '/api/v3/contents/generations/tasks/mock-copy') {
      return Promise.resolve(Response.json({ id:'mock-copy', status:'succeeded', content:{ video_url:calls.at(-1).body.duration === 30 ? resultUrl.replace('offline.mp4','long.mp4') : resultUrl },
        usage:{ completion_tokens:1000, total_tokens:1000 } }));
    }
    const parsed = new URL(url);
    if (parsed.hostname === host) {
      const route = parsed.pathname;
      assetRequests.push(route);
      assert.equal(init.headers.Authorization, 'Bearer fixture-only');
      const ok = payload => Promise.resolve(Response.json(payload));
      if (route === '/api/auth/me') return ok({authenticated:true});
      if (route === '/api/asset-group/list') return ok({items:[]});
      if (route === '/api/asset-group/create') return ok({groupId:'group-local'});
      if (route === '/api/asset/upload-file') {
        assert.ok(init.body.get('file').size > 0);
        return ok({uploadId:'upload-local',url:'https://offline.invalid/transient',assetType:'Image'});
      }
      if (route === '/api/asset/create') {
        remoteName = JSON.parse(init.body).name;
        return Promise.resolve(Response.json({error:'lost receipt'}, {status:503}));
      }
      if (route === '/api/asset/list') {
        assert.equal(parsed.searchParams.get('name'), remoteName);
        return ok({items:[{assetId:'private-on-demand',status:'processing',name:remoteName}]});
      }
      if (route === '/api/asset/get') return ok({assetId:parsed.searchParams.get('assetId'),status:'active'});
      assert.fail('unexpected fixture path ' + route);
    }
    assert.equal(parsed.hostname, '127.0.0.1');
    return nativeFetch(url, init);
  });
  const request = async (method, route, body, cookie) => {
    const res = await f.request(method, route, body, cookie, { 'X-Request-ID': randomUUID() });
    assert.ok([200, 201].includes(res.status), route + ' ' + (res.body.error?.message || res.status));
    return res;
  };
  const post = (route, data, cookie) => request('POST', route, data, cookie);
  const login = async username => (await post('/auth/login', { username, password: 'fixture-password' })).cookie;
  const admin = await login('catalog-admin');
  const conn = (await post('/admin/provider-connections', {
    provider: 'richbest', name: 'test relay', base_url: 'https://' + host + '/v1', api_key: 'fixture-only', is_active: true,
  }, admin)).body.data;
  await post('/admin/model-discovery/provider-' + conn.id + '/import',
    { models: [model, flash], capabilities: { [model]: 'video', [flash]: 'video' }, source: 'richbest_models' }, admin);
  const list = await request('GET', '/admin/provider-connections', undefined, admin);
  const config = list.body.data.find(x => x.id === conn.id).bindings[0].id;
  const draft = await post('/admin/price-books', { name: 'test rates', provider: 'richbest', status: 'draft',
    items: [model, flash].map(model => ({ model, service_type: 'video', meter: 'output_token', unit_price: 10, conditions_json: { unit_size: 1000000 } })) }, admin);
  await post('/admin/price-books/' + draft.body.data.id + '/publish', {
    confirm: true, reason: 'isolated fixture', idempotency_key: randomUUID(), notify_users: false,
  }, admin);
  for (const model of ['doubao-seedance-2.6', flash]) await post('/admin/model-catalog', { service_type: 'video', model, status: 'active', config_id: config }, admin);
  const project = async cookie => (await post('/dramas', { title: 'video id test' }, cookie)).body.data.id;
  const create = async username => {
    const user = await post('/admin/users', { username, password: 'fixture-password' }, admin);
    const id = user.body.data.id;
    await post('/admin/users/' + id + '/balance-adjustments',
      { reason: 'isolated fixture', amount_credits: 10000, operation: 'grant', idempotency_key: randomUUID() }, admin);
    const cookie = await login(username);
    return { username, id, cookie, drama: await project(cookie) };
  };
  const user = await create('test-artist-a');
  const submit = async (actor = user, overrides = {}, omni = false) => {
    const body = { drama_id: actor.drama, model, provider: 'richbest', ai_config_id: config, prompt: 'lake',
      duration: 4, resolution: '720p', aspect_ratio: '16:9', idempotency_key: randomUUID(),
      safety_identifier: 'caller-controlled', owner_user_id: 123456, ...overrides };
    const row = (await post(omni ? '/omni-video-jobs' : '/videos', body, actor.cookie)).body.data;
    return { id: row.video_generation_id || row.id, task: row.task_id, actor, key: body.idempotency_key };
  };
  const read = async job => (await request('GET', '/videos/' + job.id, undefined, job.actor.cookie)).body.data;
  const failed = job => waitFor(async () => {
    const row = await read(job);
    return row.status === 'failed' && row;
  });
  const capabilities = (await request('GET', '/video-model-capabilities', undefined, user.cookie)).body.data;
  const full = capabilities.find(c => c.model === model);
  assert.deepEqual(full.limits.resolutions, ['720p', '1080p', '4k']);
  assert.equal(full.limits.duration.max, 30);
  assert.equal(full.limits.reference_image_optimization.max_bytes, 30 * 1024 ** 2);
  assert.equal(capabilities.find(c => c.model === flash).limits.reference_image_optimization.max_bytes, 30 * 1024 ** 2);
  assert.equal(full.supports.video_reference, true);
  assert.equal(full.supports.audio_reference, true);
  await post('/omni-video-jobs/quote', { model, duration: 24, aspect_ratio: '16:9' }, user.cookie);
  const text = await submit(user, { duration: 24, resolution: undefined, seed: 22, camera_fixed: false }, true);
  await failed(text);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].body.duration, 24);
  assert.equal(calls[0].body.resolution, '720p');
  assert.equal(calls[0].body.omni_reference_task_type, 'auto');
  const resolution = flash.includes('2.6') ? '1080p' : '720p';
  // The project workbench requests 30s even when an older 15s storyboard is still visible to the worker.
  const episodeId = f.db.prepare("INSERT INTO episodes(drama_id,episode_number,title) VALUES (?,5,'episode')").run(user.drama).lastInsertRowid;
  const shotId = f.db.prepare("INSERT INTO storyboards(episode_id,storyboard_number,title,duration) VALUES (?,1,'shot',15)").run(episodeId).lastInsertRowid;
  const classic = await submit(user, { storyboard_id: shotId, model: flash, resolution, duration: 30, seed: 17, camera_fixed: true });
  await failed(classic);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].body.model, flash);
  assert.equal(calls[1].body.duration, 30);
  assert.equal(calls[1].body.resolution, resolution);
  for (const { body, key } of calls) {
    assert.ok(key);
    assert.ok(body.safety_identifier && body.safety_identifier !== 'caller-controlled');
    for (const k of ['task_type','camera_fixed','seed']) assert.ok(!(k in body), k);
  }

  const now = new Date().toISOString();
  const tenant = require('../src/services/tenantService').tenantForUser(f.db, user.id).id;
  const addConfig = key => f.db.prepare(`INSERT INTO ai_service_configs
    (service_type,provider,name,base_url,api_key,model,is_active,created_at,updated_at)
    VALUES ('jimeng2_character_auth','richbest_asset_v3',?,'https://api.richbest.cn',?,'[]',1,?,?)`)
    .run('fixture asset',key,now,now).lastInsertRowid;
  const cert = JSON.stringify({status:'active',asset_url:'asset://old-private'});
  const id = f.db.prepare(`INSERT INTO assets
    (name,type,owner_user_id,drama_id,url,width,height,file_size,processing_status,seedance2_asset,requires_sd2_identity,created_at,updated_at)
    VALUES ('photo.png','image',?,?,'/static/photo.png',1280,720,2048,'ready',?,1,?,?)`).run(user.id,user.drama,cert,now,now).lastInsertRowid;
  const bind = (config, remote, fingerprint, group = tenant) => f.db.prepare(`INSERT INTO external_asset_bindings
    (tenant_id,owner_user_id,resource_type,resource_id,ai_config_id,provider,remote_asset_id,source_fingerprint,status,created_at,updated_at)
    VALUES (?,?,'asset',?,?,'richbest_asset_v3',?,?,'active',?,?)`).run(group,user.id,id,config,remote,fingerprint,now,now);
  bind(addConfig('other-key'), 'old-private', 'same-version');
  bind(addConfig('fixture-only'), 'old-version', 'previous-version');
  bind(addConfig('fixture-only'), 'wrong-tenant', 'same-version', tenant + 100);
  const holds = () => f.db.prepare("SELECT COUNT(*) n FROM billing_transactions WHERE type='authorization'").get().n;
  const before = holds();
  const assets = [{ asset_id: id, usage: 'reference' }];
  const invalid = await f.request('POST','/omni-video-jobs',{drama_id:user.drama, model, prompt:'lake',duration:4,
    resolution:'720p',assets,idempotency_key:randomUUID()},user.cookie,{'X-Request-ID':randomUUID()});
  assert.equal(invalid.status,400,JSON.stringify(invalid.body));
  assert.match(JSON.stringify(invalid.body), /私有素材/);
  assert.equal(holds(),before);
  assert.equal(calls.length,2);
  bind(addConfig('fixture-only'), 'certified-copy', 'same-version');
  const img = await submit(user, { assets, storyboard_id: shotId, model: flash, resolution: '480p', duration: 30 }, true);
  const result = await waitFor(async () => {
    const row = await read(img);
    return row.status !== 'processing' && row;
  }, 30000);
  assert.equal(result.status, 'completed', result.error_msg);
  assert.ok(fs.existsSync(path.join(storage, result.local_path)));
  assert.equal(calls.length,3);
  assert.equal(calls[2].body.omni_reference_task_type,'reference');
  assert.equal(calls[2].body.duration, 30);
  assert.equal(result.duration, 30);
  assert.equal(result.output_duration_ms, 30000);
  assert.deepEqual(calls[2].body.content[1], { type:'image_url', role:'reference_image', image_url:{url:'asset://certified-copy'} });
  assert.equal(f.db.prepare('SELECT seedance2_asset FROM assets WHERE id=?').get(id).seedance2_asset,cert);
  const frames = await submit(user, {storyboard_id:shotId,model:flash,duration:30,creation_mode:'first_last_frame',assets:[{asset_id:id,usage:'first_frame'}]},true);
  const frameResult = await failed(frames);
  assert.equal(calls.length,4,frameResult.error_msg);
  assert.equal(calls[3].body.duration, 30);
  assert.equal(calls[3].body.content[1].role,'first_frame');
  assert.equal(calls[3].body.ratio,'adaptive');
  const media = (type, name, remote) => {
    const meta = JSON.stringify({ codec:'h264', frame_rate:24, audio_codecs:[] });
    const asset = f.db.prepare(`INSERT INTO assets
      (name,type,owner_user_id,drama_id,url,width,height,file_size,duration,metadata_json,processing_status,seedance2_asset,created_at,updated_at)
      VALUES (?,?,?,?,?,1280,720,2048,4,?,'ready',?,?,?)`).run(name,type,user.id,user.drama,'/static/'+name,meta,
        JSON.stringify({status:'active',asset_url:'asset://'+remote}),now,now).lastInsertRowid;
    f.db.prepare(`INSERT INTO external_asset_bindings
      (tenant_id,owner_user_id,resource_type,resource_id,ai_config_id,provider,asset_type,remote_asset_id,source_fingerprint,status,created_at,updated_at)
      VALUES (?,?,'asset',?,?,'richbest_asset_v3',?,?,?,'active',?,?)`)
      .run(tenant,user.id,asset,addConfig('fixture-only'),type,remote,'current',now,now);
    return { asset_id:asset, usage:'reference' };
  };
  const mixed = await submit(user, { assets:[
    media('video','input.mp4','private-video'), media('audio','input.wav','private-audio'),
  ] }, true);
  const mixedResult = await failed(mixed);
  assert.equal(calls.length,5,mixedResult.error_msg);
  assert.deepEqual(calls[4].body.content.slice(1), [
    { type:'video_url', role:'reference_video', video_url:{url:'asset://private-video'} },
    { type:'audio_url', role:'reference_audio', audio_url:{url:'asset://private-audio'} },
  ]);
  assert.equal(holds(),before+3);
  await f.restart();
  user.cookie = await login(user.username);
  const restored = await read(img);
  assert.equal(restored.status,'completed');
  assert.equal(restored.local_path,result.local_path);
  assert.equal(restored.output_duration_ms, 30000);
  assert.equal((await read(text)).status,'failed');
  assert.equal(calls.length,5);
  assert.equal(holds(),before+3);
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM billing_transactions WHERE type='void'").get().n,4);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM billing_usage_logs').get().n,1);

  // Opt in by binding a material service under the same credential to this tenant.
  const target = addConfig('fixture-only');
  f.db.prepare(`INSERT INTO tenant_sd2_config_bindings(tenant_id,ai_config_id,is_active,created_at,updated_at)
    VALUES(?,?,1,?,?)`).run(tenant,target,now,now);
  const sourceConfig = addConfig('old-key');
  const localPhoto = async suffix => {
    const name = 'local-' + suffix + '.png';
    const file = path.join(storage, name);
    await require('sharp')({create:{width:1280,height:720,channels:3,background:'blue'}}).png().toFile(file);
    const certification = JSON.stringify({status:'active',asset_url:'asset://old-' + suffix,sd2_provider:'richbest_asset_v3'});
    const photo = f.db.prepare(`INSERT INTO assets
      (name,type,owner_user_id,drama_id,url,local_path,width,height,file_size,processing_status,seedance2_asset,requires_sd2_identity,created_at,updated_at)
      VALUES (?,'image',?,?,?,?,1280,720,?,'ready',?,1,?,?)`)
      .run(name,user.id,user.drama,'/static/'+name,name,fs.statSync(file).size,certification,now,now).lastInsertRowid;
    const row = f.db.prepare('SELECT * FROM assets WHERE id=?').get(photo);
    const hash = require('../src/services/richbestAssetV3Service').sourceFingerprint(row, file);
    const binding = f.db.prepare(`INSERT INTO external_asset_bindings
      (tenant_id,owner_user_id,resource_type,resource_id,ai_config_id,provider,asset_type,remote_asset_id,
       source_fingerprint,source_local_path,status,created_at,updated_at)
      VALUES (?,?,'asset',?,?,'richbest_asset_v3','Image',?,?,?,'active',?,?)`)
      .run(tenant,user.id,photo,sourceConfig,'old-'+suffix,hash,name,now,now).lastInsertRowid;
    return {assets:[{asset_id:photo}],file,photo,certification,binding,hash};
  };
  const source = await localPhoto('first');
  const jobs = await Promise.all([model,flash].map(model => submit(user,{model,assets:source.assets},true)));
  await Promise.all(jobs.map(failed));
  assert.deepEqual(assetRequests, ['/api/auth/me','/api/asset-group/list','/api/asset-group/create',
    '/api/asset/upload-file','/api/asset/create','/api/asset/list','/api/asset/get']);
  assert.equal(calls.length,7);
  for (const c of calls.slice(-2)) assert.equal(c.body.content[1].image_url.url,'asset://private-on-demand');
  assert.equal(f.db.prepare('SELECT seedance2_asset FROM assets WHERE id=?').get(source.photo).seedance2_asset,source.certification);
  const changed = await localPhoto('changed');
  fs.appendFileSync(changed.file,'changed');
  const denied = await submit(user,{assets:changed.assets},true);
  await failed(denied);
  assert.equal(calls.length,7);
  assert.equal(assetRequests.length,7);
  assert.ok(f.db.prepare(`SELECT 1 FROM billing_transactions b JOIN video_generations v
    ON v.billing_authorization_id=b.authorization_id WHERE v.id=? AND b.type='void'`).get(denied.id));

  // Stop before dispatch, persist the upstream processing state and reopen
  // SQLite as on restart. Recovery may look up this ID, never POST it again.
  const resumed = await localPhoto('recovery');
  // Include one ordinary image alongside the certified reference. At 5120px
  // an accidental fallback to the older 4096px resize policy would be visible.
  const sharp = require('sharp');
  const file = path.join(storage, '5k.png');
  await sharp({ create: { width: 5120, height: 2880, channels: 3, background: 'blue' } }).png().toFile(file);
  fs.truncateSync(file, 31 * 1024 ** 2);
  const photo = f.db.prepare(`INSERT INTO assets
    (name,type,owner_user_id,drama_id,url,local_path,width,height,file_size,processing_status,created_at,updated_at)
    VALUES ('5k.png','image',?,?,'/static/5k.png','5k.png',5120,2880,?,'ready',?,?)`)
    .run(user.id, user.drama, fs.statSync(file).size, now, now).lastInsertRowid;
  async function checkCopy(ref) {
    assert.ok(ref.startsWith('data:image/jpeg;base64,'));
    const bytes = Buffer.from(ref.split(',')[1], 'base64');
    assert.ok(bytes.length <= 24 * 1024 ** 2);
    const { width, height } = await sharp(bytes).metadata();
    assert.deepEqual([width, height], [5120, 2880]);
    assert.equal(fs.statSync(file).size, 31 * 1024 ** 2);
  }
  const mixedRecovery = flash === 'doubao-seedance-2.6-flash';
  if (mixedRecovery) resumed.assets.push({ asset_id: photo });
  const videoService = require('../src/services/videoService');
  let parked = false;
  const pauseDispatch = t.mock.method(videoService,'processVideoGeneration',async () => { parked=true; });
  const waiting = await submit(user,{assets:resumed.assets},true);
  await waitFor(() => parked);
  pauseDispatch.mock.restore();
  const plan = f.db.prepare('SELECT * FROM richbest_video_asset_jobs WHERE generation_id=?').get(waiting.id);
  assert.equal(plan.state,'preparing');
  f.db.prepare(`INSERT INTO richbest_video_asset_copies(source_binding_id,source_fingerprint,scope_hash,
    state,remote_name,remote_asset_id,created_at,updated_at) VALUES(?,?,?,'processing','prior','previous-id',?,?)`)
    .run(resumed.binding,resumed.hash,plan.scope_hash,now,now);
  await f.restart();
  user.cookie = await login(user.username);
  videoService.resumeProcessingVideoGenerations(f.db, f.log);
  const recovered = await failed(waiting);
  assert.equal(calls.length,8,recovered.error_msg);
  assert.equal(calls.at(-1).body.content[1].image_url.url,'asset://previous-id');
  if (mixedRecovery) await checkCopy(calls.at(-1).body.content[2].image_url.url);
  await failed(await submit(user,{assets:source.assets},true));
  assert.equal(calls.length,9);
  assert.equal(calls.at(-1).body.content[1].image_url.url,'asset://private-on-demand');
  assert.deepEqual(assetRequests.slice(7), ['/api/asset/get']);
  assert.equal(holds(),before+8);
  const extra = await localPhoto('batch');
  const operator = await login('catalog-admin');
  const route = '/admin/richbest-asset-copies';
  const body = {tenant_id:tenant,config_id:config,target_id:require('../src/services/richbestVideoAssets').targetFor(f.db,require('../src/services/aiConfigService').getConfig(f.db,config),tenant).id,binding_ids:[extra.binding],
    confirm:true,reason:'fixture copy',idempotency_key:randomUUID()};
  assert.equal((await f.request('POST',route,body,user.cookie)).status,403);
  assert.equal((await f.request('POST',route,{...body,tenant_id:tenant+100},operator)).status,400);
  await post(route,body,operator);
  await post(route,body,operator);
  const status = async cookie => (await request('GET',route+'/'+body.idempotency_key,undefined,cookie)).body.data.items[0].state;
  await waitFor(async () => (await status(operator)) !== 'pending',15000);
  assert.equal(await status(operator),'active');
  await f.restart();
  const fresh = await login('catalog-admin');
  await post(route,body,fresh);
  assert.equal(await status(fresh),'active');
  assert.equal(assetRequests.filter(r=>r==='/api/asset/upload-file').length,2);
  assert.equal(f.db.prepare('SELECT status FROM external_asset_bindings WHERE id=?').get(extra.binding).status,'active');
  assert.equal(holds(),before+8);

  if (flash !== 'doubao-seedance-2.6-flash') return;
  // An editor uses an image registered by another group on the same service.
  user.cookie = await login(user.username);
  const artist = await create('project-artist');
  const group = f.db.prepare("INSERT INTO tenants(name,created_at,updated_at) VALUES('art',?,?)").run(now,now).lastInsertRowid;
  f.db.prepare('UPDATE tenant_memberships SET tenant_id=? WHERE user_id=?').run(group,artist.id);
  f.db.prepare('INSERT INTO tenant_sd2_config_bindings(tenant_id,ai_config_id,is_active,created_at,updated_at) VALUES(?,?,1,?,?)')
    .run(group,target,now,now);
  const shared = await localPhoto('shared');
  const approved = JSON.stringify({ ...JSON.parse(shared.certification), source_fingerprint:shared.hash });
  f.db.prepare('UPDATE assets SET owner_user_id=?,drama_id=?,seedance2_asset=? WHERE id=?')
    .run(artist.id,artist.drama,approved,shared.photo);
  f.db.prepare('UPDATE external_asset_bindings SET local_asset_id=?,tenant_id=?,owner_user_id=?,ai_config_id=? WHERE id=?')
    .run(shared.photo,group,artist.id,target,shared.binding);
  const role = value => request('PUT','/dramas/'+artist.drama+'/collaboration/members',
    {username:user.username,role:value},artist.cookie);
  const input = { drama_id:artist.drama,model:flash,assets:shared.assets };
  const noSubmit = async (overrides={}) => {
    const result = await f.request('POST','/omni-video-jobs',{...input,prompt:'lake',duration:4,resolution:'720p',
      idempotency_key:randomUUID(),...overrides},user.cookie,{'X-Request-ID':randomUUID()});
    assert.ok([400,403,404].includes(result.status),JSON.stringify(result.body));
    assert.equal(holds(),before+8);
    assert.equal(calls.length,9);
  };
  await noSubmit();
  await role('viewer');
  await noSubmit();
  await role('editor');
  await noSubmit({ drama_id:user.drama });
  await noSubmit({ assets:[{url:'asset://old-shared',type:'image'}] });
  f.db.prepare('UPDATE external_asset_bindings SET ai_config_id=? WHERE id=?').run(sourceConfig,shared.binding);
  await noSubmit();
  f.db.prepare('UPDATE external_asset_bindings SET ai_config_id=?,source_fingerprint=? WHERE id=?').run(target,'changed',shared.binding);
  await noSubmit();
  f.db.prepare('UPDATE external_asset_bindings SET source_fingerprint=? WHERE id=?').run(shared.hash,shared.binding);
  const requestsBefore = assetRequests.length;
  const sent = await submit(user,input,true);
  const completed = await waitFor(async () => {
    const row = await read(sent);
    return row.status !== 'processing' && row;
  },30000);
  assert.equal(completed.status,'completed',completed.error_msg);
  assert.equal(calls.at(-1).body.content[1].image_url.url,'asset://old-shared');
  assert.equal(holds(),before+9);
  assert.equal(assetRequests.length,requestsBefore);
  assert.equal(f.db.prepare('SELECT owner_user_id FROM video_generations WHERE id=?').get(sent.id).owner_user_id,user.id);

  // Revoke edit rights between admission and provider submission.
  let resume;
  const pauseWorker = t.mock.method(videoService,'processVideoGeneration',(...args) => {
    resume = () => videoService.processVideoGeneration(...args);
  });
  const revoked = await submit(user,input,true);
  await waitFor(()=>resume);
  pauseWorker.mock.restore();
  await role('viewer');
  await resume();
  assert.match((await failed(revoked)).error_msg,/协作项目/);
  assert.equal(calls.length,10);
  assert.ok(f.db.prepare("SELECT 1 FROM billing_transactions b JOIN video_generations v ON v.billing_authorization_id=b.authorization_id WHERE v.id=? AND b.type='void'").get(revoked.id));
  await f.restart();
  user.cookie=await login(user.username);
  assert.equal((await read(sent)).status,'completed');
  const jobId = f.db.prepare('SELECT id FROM omni_video_jobs WHERE video_generation_id=?').get(sent.id).id;
  for (const path of ['/omni-video-jobs','/omni-video-jobs/'+jobId,'/video-generations/'+sent.id+'/history-detail','/videos/'+sent.id]) {
    const response = await request('GET',path,undefined,user.cookie);
    assert.doesNotMatch(JSON.stringify(response.body), /project_asset_bindings_v1|asset:\/\/old-shared/);
  }
  assert.equal((await read(img)).local_path,result.local_path);
  assert.equal(f.db.prepare('SELECT seedance2_asset FROM assets WHERE id=?').get(shared.photo).seedance2_asset,approved);
  assert.equal(calls.length,10);
  assert.equal(assetRequests.length,requestsBefore);

  // An ordinary local image must use an optimized inline copy without starting
  // a certification job. The fixture rejects inline requests after recording.
  const optimized = await submit(user, { assets: [{ asset_id: photo }] }, true);
  const failure = await failed(optimized);
  assert.equal(calls.length, 11, failure.error_msg);
  const optimizedBody = calls.at(-1).body;
  assert.equal(optimizedBody.model, model);
  assert.equal(optimizedBody.omni_reference_task_type, 'reference');
  await checkCopy(optimizedBody.content[1].image_url.url);
  assert.equal(assetRequests.length, requestsBefore);
});
