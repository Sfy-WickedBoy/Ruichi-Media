'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash, randomUUID } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { modelCatalogFixture } = require('./helpers/modelCatalogFixture');
const { getFfmpegPath, getFfprobePath } = require('../src/utils/ffmpegPath');
const auth = require('../src/services/authService');

process.env.MINIDRAMA_PROFILE = 'dev';
const hash = data => createHash('sha256').update(data).digest('hex');
const route = '/media/upload-sessions';

async function setup(t) {
  const f = await modelCatalogFixture();
  t.after(() => f.close());
  const login = async username => (await f.request('POST', '/auth/login', { username, password: 'fixture-password' })).cookie;
  const cookie = await login(f.admin.username);
  const other = await login(auth.createUser(f.db, { username: 'upload-other', password: 'fixture-password' }, f.admin.id).username);
  const start = body => f.request('POST', route, body, cookie);
  const put = async (id, index, data, digest = hash(data), account = cookie) => {
    const res = await fetch(f.base + route + '/' + id + '/parts/' + index, {
      method: 'PUT', headers: { cookie: account, 'Content-Type': 'application/octet-stream', 'X-Chunk-SHA256': digest }, body: data,
    });
    return { status: res.status, body: await res.json() };
  };
  const complete = (id, session = cookie) => f.request('POST', route + '/' + id + '/complete', {}, session);
  return { f, start, put, complete, cookie, other };
}

test('chunk order, hash, declared size, account isolation and file binding are enforced by HTTP', async t => {
  const { f, start, put, complete, cookie, other } = await setup(t);
  const bytes = Buffer.alloc(25);
  bytes.write('ftyp', 4);
  const body = { purpose:'media', client_id:randomUUID(), size:bytes.length, filename:'短片.mp4', sha256:hash(bytes) };
  const created = await start(body);
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const id = created.body.data.id;
  assert.equal((await start({ ...body, size:2 ** 31 + 1 })).status, 400);
  assert.equal((await start({ ...body, filename:'other.mp4' })).status, 409);
  assert.equal((await start({ ...body, purpose:'upscale' })).status, 409);
  assert.equal((await put(id, 0, bytes, hash(bytes), other)).status, 404);
  assert.equal((await put(id, 1, bytes)).status, 409);
  assert.equal((await put(id, 0, bytes, '0'.repeat(64))).status, 400);
  assert.equal((await put(id, 0, bytes.subarray(0, 23))).status, 400);
  assert.equal((await complete(id)).status, 409);
  assert.equal((await put(id, 0, bytes)).status, 200);
  const changed = Buffer.from(bytes); changed[18]++;
  assert.equal((await put(id, 0, changed)).status, 409);
  assert.equal((await complete(id, other)).status, 404);
  const file = path.join(f.root, 'storage', '.upload-parts', id + '.part');
  fs.writeFileSync(file, changed);
  assert.equal((await complete(id)).status, 400);
  assert.equal(f.db.prepare('SELECT count(*) n FROM assets').get().n, 0);
  assert.equal((await f.request('GET', route+'/'+id,undefined,cookie)).body.data.completed,false);
});

test('a stalled flush releases SQLite, rejects conflicting bytes and resumes the unconfirmed part after restart', { timeout: 20000 }, async t => {
  const { f, start, put, cookie } = await setup(t);
  const bytes = Buffer.alloc(25);
  bytes.write('ftyp', 4);
  const body = { purpose:'media', client_id:randomUUID(), size:bytes.length, filename:'片段.mp4', sha256:hash(bytes) };
  const { id } = (await start(body)).body.data;
  const file = path.join(f.root, 'storage', '.upload-parts', id + '.part');
  const open = fs.promises.open;
  let stalled, release;
  const paused = new Promise(resolve => { stalled = resolve; });
  const resume = new Promise(resolve => { release = resolve; });
  const mock = t.mock.method(fs.promises, 'open', async (...args) => {
    const fd = await open(...args);
    if (args[0] === file) fd.datasync = async () => {
      stalled();
      await resume;
      throw Object.assign(new Error('flush failed'), { code: 'EIO' });
    };
    return fd;
  });
  const attempt = put(id, 0, bytes);
  try {
    await Promise.race([paused, attempt.then(() => assert.fail('未等待分片写入'))]);
    assert.equal(f.db.inTransaction, false);
    assert.equal((await f.request('GET', route+'/'+id, undefined, cookie)).body.data.received_bytes, 0);
    assert.equal((await start({ ...body, client_id:randomUUID() })).status, 200);
    const otherBytes = Buffer.from(bytes);
    otherBytes[16]++;
    assert.equal((await put(id, 0, otherBytes)).status, 409);
  } finally {
    release();
    mock.mock.restore();
  }
  assert.equal((await attempt).status, 503);
  await f.restart();
  assert.equal((await start(body)).body.data.received_bytes, 0);
  const requests = await Promise.all([put(id, 0, bytes), put(id, 0, bytes)]);
  for (const r of requests) assert.equal(r.body.data.received_bytes, bytes.length);
  assert.deepEqual(fs.readFileSync(file), bytes);
});

test('two-part video resumes after restart, lost acknowledgements and concurrent finalization for both upload entry points', async t => {
  if ([getFfmpegPath(),getFfprobePath()].some(bin => spawnSync(bin,['-version'], {windowsHide:true}).status !== 0)) {
    t.skip('ffmpeg and ffprobe required for the real media import test');
    return;
  }
  const { f, start, put, complete, cookie } = await setup(t);
  const target = path.join(f.root,'blue.mp4');
  const encode = spawnSync(getFfmpegPath(), ['-hide_banner','-loglevel','error','-f','lavfi','-i','color=c=blue:s=640x360:r=24:d=1','-c:v','mpeg4',target], {windowsHide:true});
  assert.equal(encode.status,0,String(encode.stderr));
  const padding = Buffer.alloc(2 * 1024 ** 2);
  padding.writeUInt32BE(padding.length);
  padding.write('free', 4);
  const bytes = Buffer.concat([fs.readFileSync(target), padding]);
  for (const purpose of ['media','upscale']) {
    const body = { client_id:randomUUID(), filename:'蓝色视频.mp4', purpose, size:bytes.length, sha256:hash(bytes) };
    const { id, part_size } = (await start(body)).body.data;
    const first = bytes.subarray(0,part_size);
    assert.equal((await put(id,0,first)).status,200);
    await f.restart();
    const resumed = (await start(body)).body.data;
    assert.equal(resumed.id,id);
    assert.equal(resumed.received_bytes,part_size);
    assert.equal((await put(id,0,first)).body.data.received_bytes,part_size);
    assert.equal((await put(id,1,bytes.subarray(part_size))).status,200);
    const [a, b] = await Promise.all([complete(id), complete(id)]);
    assert.equal(a.status,200,JSON.stringify(a.body));
    assert.deepEqual(a.body.data,b.body.data);
    assert.equal(fs.existsSync(path.join(f.root,'storage','.upload-parts',id+'.part')),false);
    await f.restart();
    const saved = (await complete(id)).body.data;
    assert.deepEqual(saved,a.body.data);
    if (purpose === 'media') {
      assert.equal(saved.asset.width,640);
      assert.equal(hash(fs.readFileSync(path.join(f.root,'storage',saved.asset.local_path))), hash(bytes));
      assert.equal(f.db.prepare('SELECT count(*) n FROM assets').get().n,1);
    } else {
      assert.equal(saved.source.width,640);
      const media = await fetch(f.base+'/video-upscales/'+saved.id+'/media/source',{headers:{cookie,Range:'bytes=0-11'}});
      assert.equal(media.status,206);
      assert.deepEqual(Buffer.from(await media.arrayBuffer()),bytes.subarray(0,12));
      assert.equal(f.db.prepare('SELECT count(*) n FROM standalone_video_upscale_jobs').get().n,1);
    }
  }
});
