'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { fork } = require('node:child_process');
const { once } = require('node:events');
const { randomUUID } = require('node:crypto');
const { setTimeout: sleep } = require('node:timers/promises');
const { modelCatalogFixture } = require('./helpers/modelCatalogFixture');

process.env.MINIDRAMA_PROFILE = 'dev';

test('a lost acknowledgement and a process killed during dispatch cannot resubmit or release the same order', { timeout: 45000 }, async t => {
  const f = await modelCatalogFixture();
  let child, base, token, resumedImage, calls = 0;
  const requested = Promise.withResolvers();
  const provider = http.createServer((req, res) => {
    req.resume();
    calls++;
    requested.resolve();
    if (resumedImage) {
      res.writeHead(200, { 'Content-Type': 'application/json', 'X-Request-ID': 'fixture-recovery' });
      return res.end(JSON.stringify({ data: [{ b64_json: resumedImage }] }));
    }
    // Deliberately never reply. The worker is terminated while waiting.
    res.on('error', () => {});
  });
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  async function stop() {
    if (!child || child.exitCode !== null || child.signalCode) return;
    const exited = once(child, 'exit');
    child.kill('SIGKILL');
    await exited;
  }
  t.after(async () => {
    await stop();
    provider.closeAllConnections();
    provider.close();
    await f.close();
  });

  fs.writeFileSync(path.join(f.root, 'empty.env'), '');
  f.db.prepare("UPDATE ai_service_configs SET base_url=?, api_protocol='openai' WHERE id=?")
    .run('http://127.0.0.1:' + provider.address().port, f.config.id);
  const logs = [];
  async function start() {
    child = fork(path.join(__dirname, 'helpers/appHttpProcess.js'), [], {
      cwd: f.root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      env: {
        PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: f.root, TMP: f.root,
        MINIDRAMA_PROFILE: 'dev', NODE_ENV: 'test', MINIDRAMA_ENV_FILE: path.join(f.root, 'empty.env'),
        WEB_DIST_PATH: path.join(f.root, 'no-frontend'),
      },
    });
    child.stdout.on('data', chunk => logs.push(String(chunk)));
    child.stderr.on('data', chunk => logs.push(String(chunk)));
    const info = await Promise.race([
      once(child, 'message').then(([data]) => data),
      once(child, 'exit').then(([code]) => { throw new Error('Unexpected exit ' + code + ' ' + logs.join('').slice(-1550)); }),
    ]);
    base = 'http://127.0.0.1:' + info.port + '/api/v1';
  }
  const request = async (method, url, data, operation, expected = 200) => {
    const trace = randomUUID();
    const r = await fetch(base + url, { method, headers: {
      'Content-Type': 'application/json', 'X-Request-ID': trace,
      ...(token ? { 'X-LMD-Session': token } : {}), ...(operation ? { 'X-Client-Operation': operation } : {}),
    }, body: data === undefined ? undefined : JSON.stringify(data) });
    const result = await r.json();
    assert.equal(r.headers.get('x-request-id'), trace);
    assert.equal(r.status, expected, result.error?.message);
    return result.data;
  };
  await start();
  token = (await request('POST', '/auth/login', { username: f.admin.username, password: 'fixture-password' })).token;
  assert.ok(token);
  const before = await request('POST', '/dramas', { title: '历史记录', description: '第一版' }, null, 201);
  await request('PUT', '/dramas/' + before.id + '/outline', { expected_description: '第一版', summary: '修订' });
  await request('PUT', '/dramas/' + before.id + '/outline', { expected_description: '第一版', summary: '过期草稿' }, null, 409);
  const now = new Date().toISOString();
  const character = f.db.prepare('INSERT INTO characters(drama_id,name,polished_prompt,created_at,updated_at) VALUES(?,?,?,?,?)')
    .run(before.id, '角色', 'green', now, now).lastInsertRowid;
  const endpoint = '/characters/' + character + '/generate-image';
  const operation = randomUUID();
  const body = { model: 'existing-image' };
  // A real HTTP intermediary receives the upstream acknowledgement but drops
  // it before the client can read it. Only the operation ID survives.
  const gateway = http.createServer((req, res) => {
    const upstream = http.request(base + req.url, { method: 'POST', headers: req.headers }, response => {
      response.resume();
      response.once('end', () => res.destroy());
    });
    upstream.once('error', () => res.destroy());
    req.pipe(upstream);
  });
  gateway.listen(0, '127.0.0.1');
  await once(gateway, 'listening');
  t.after(() => { gateway.closeAllConnections(); gateway.close(); });
  await assert.rejects(fetch('http://127.0.0.1:' + gateway.address().port + endpoint, {
    method:'POST', headers:{'Content-Type':'application/json', 'X-LMD-Session':token, 'X-Client-Operation':operation},
    body: JSON.stringify(body),
  }));
  await requested.promise;
  const lookup = () => request('GET', '/submission-receipts/' + operation);
  const accepted = await lookup();
  assert.equal(accepted.state, 'recorded');
  assert.ok(accepted.task_id);
  assert.equal(accepted.task_status, 'processing');
  assert.equal(f.db.prepare("SELECT count(*) n FROM submission_dispatches WHERE outcome='sending'").get().n, 1);
  await stop();
  await start();
  const recovered = await lookup();
  assert.equal(recovered.task_id, accepted.task_id);
  assert.equal((await request('POST', endpoint, body, operation)).task_id, accepted.task_id);
  const task = await request('GET', '/tasks/' + accepted.task_id);
  assert.equal(task.status, 'failed');
  assert.match(task.error, /待对账/);
  assert.equal((await request('GET', '/dramas/' + before.id)).description, '修订');
  await sleep(150);
  assert.equal(calls, 1);
  assert.equal(f.db.prepare('SELECT count(*) n FROM async_tasks').get().n, 1);
  assert.equal(f.db.prepare("SELECT count(*) n FROM billing_reconciliation_cases WHERE status='pending'").get().n, 1);
  assert.equal(f.db.prepare("SELECT count(*) n FROM billing_transactions WHERE type IN ('void','settlement')").get().n, 0);
  assert.equal(f.db.prepare('SELECT count(*) n FROM billing_usage_logs').get().n, 0);

  // Exercise the opposite interruption window: the task has an HTTP receipt
  // but no worker acquired it. Hold only this isolated DB's claim statement.
  f.db.exec(`CREATE TRIGGER hold_queue BEFORE UPDATE OF claimed_at ON resource_image_queue
    WHEN OLD.claimed_at IS NULL BEGIN SELECT RAISE(IGNORE); END`);
  const queuedOperation = randomUUID();
  const queued = await request('POST', endpoint, body, queuedOperation);
  assert.equal((await request('GET', '/tasks/' + queued.task_id)).status, 'pending');
  const unchangedCharacter = f.db.prepare('INSERT INTO characters(drama_id,name,polished_prompt,created_at,updated_at) VALUES(?,?,?,?,?)')
    .run(before.id, '未修改的角色', 'blue', now, now).lastInsertRowid;
  const unchangedEndpoint = '/characters/' + unchangedCharacter + '/generate-image';
  const unchangedOperation = randomUUID();
  const unchanged = await request('POST', unchangedEndpoint, body, unchangedOperation);
  assert.equal((await request('GET', '/tasks/' + unchanged.task_id)).status, 'pending');
  await stop();
  f.db.exec('DROP TRIGGER hold_queue');
  f.db.prepare("UPDATE characters SET polished_prompt='newer edit' WHERE id=?").run(character);
  assert.equal(calls, 1);
  resumedImage = (await require('sharp')({ create: { width: 256, height: 256, channels: 3, background: 'blue' } }).png().toBuffer()).toString('base64');
  await start();
  let changed;
  for (let n = 0; n < 100; n++) {
    changed = await request('GET', '/tasks/' + queued.task_id);
    if (changed.status === 'failed') break;
    await sleep(20);
  }
  assert.match(changed.error, /资源内容已变更/);
  assert.equal((await request('POST', endpoint, body, queuedOperation)).task_id, queued.task_id);
  assert.equal(f.db.prepare('SELECT polished_prompt FROM characters WHERE id=?').get(character).polished_prompt, 'newer edit');
  let resumed;
  for (let n = 0; n < 150; n++) {
    resumed = await request('GET', '/tasks/' + unchanged.task_id);
    if (resumed.status === 'completed' || resumed.status === 'failed') break;
    await sleep(30);
  }
  assert.equal(resumed.status, 'completed', resumed.error);
  const local = JSON.parse(resumed.result).image_url;
  assert.match(local, /^\/static\//);
  await stop();
  await start();
  assert.equal((await request('POST', unchangedEndpoint, body, unchangedOperation)).task_id, unchanged.task_id);
  const media = await fetch(new URL(local, base), { headers: { 'X-LMD-Session':token } });
  assert.equal(media.status, 200);
  assert.ok((await media.arrayBuffer()).byteLength > 0);
  assert.equal(calls, 2);
  assert.equal(f.db.prepare("SELECT count(*) n FROM billing_transactions WHERE type='authorization'").get().n, 2);
  assert.equal(f.db.prepare("SELECT count(*) n FROM billing_transactions WHERE type='settlement'").get().n, 1);
  assert.equal(f.db.prepare("SELECT count(*) n FROM billing_reconciliation_cases WHERE status='pending'").get().n, 1);
  assert.equal(logs.join('').includes(token), false);
});
