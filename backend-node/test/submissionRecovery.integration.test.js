'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const http = require('node:http');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const fs = require('node:fs');
const path = require('node:path');
const sharp = require('sharp');
const { modelCatalogFixture } = require('./helpers/modelCatalogFixture');
const auth = require('../src/services/authService');

process.env.MINIDRAMA_PROFILE = 'dev';
process.env.CFG_STORAGE__TYPE = 'local';

async function setup(t) {
  const f = await modelCatalogFixture();
  t.after(() => f.close());
  process.env.CFG_STORAGE__LOCAL_PATH = path.join(f.root, 'storage');
  const cookie = (await f.request('POST', '/auth/login', { username: f.admin.username, password: 'fixture-password' })).cookie;
  const submit = (route, body, id) => f.request('POST', route, body, cookie, { 'X-Client-Operation': id });
  const read = id => f.request('GET', '/submission-receipts/' + id, undefined, cookie);
  return { f, cookie, submit, read };
}

test('lost creation response is recoverable across a restart, account isolation and revoked access', async t => {
  const { f, cookie, submit, read } = await setup(t);
  const old = await f.request('POST', '/dramas', { title: '旧项目' }, cookie);
  const id = randomUUID();
  const concurrent = await Promise.all(Array.from({length: 4}, () => submit('/dramas', { title: '新项目' }, id)));
  assert.ok(concurrent.every(row => row.status === 201 && row.body.data.id === concurrent[0].body.data.id));
  assert.equal((await submit('/dramas', { title: '其他参数' }, id)).status, 409);
  assert.equal((await submit('/creative-boards', { title: '新项目' }, id)).status, 409);
  assert.equal((await submit('/dramas', { title: '无效编号' }, 'bad')).status, 400);
  assert.equal((await f.request('GET', '/submission-receipts/' + id)).status, 401);
  const other = auth.createUser(f.db, { username: 'other-user', password: 'fixture-password' }, f.admin.id);
  const otherCookie = (await f.request('POST', '/auth/login', { username: other.username, password: 'fixture-password' })).cookie;
  assert.equal((await f.request('GET', '/submission-receipts/' + id, undefined, otherCookie)).status, 404);
  await f.restart();
  assert.equal((await read(id)).body.data.body.data.id, concurrent[0].body.data.id);
  assert.equal((await f.request('GET','/dramas/' + old.body.data.id,undefined,cookie)).body.data.title,'旧项目');
  assert.equal(f.db.prepare('SELECT count(*) n FROM submission_receipts').get().n, 1);
  assert.equal(f.db.prepare('SELECT count(*) n FROM dramas').get().n, 2);
  const drama = concurrent[0].body.data.id;
  f.db.prepare('UPDATE dramas SET owner_user_id=? WHERE id=?').run(other.id, drama);
  assert.equal((await read(id)).status, 404);
  assert.equal((await submit('/dramas', { title: '新项目' }, id)).status, 404);
});

test('image task is acknowledged before a slow supplier, duplicate requests settle only once; a broken connection stays pending reconciliation', async t => {
  const { f, cookie, submit, read } = await setup(t);
  const png = await sharp({ create: { width: 32, height: 32, channels: 3, background: 'blue' } }).png().toBuffer();
  let count = 0, release, broken = false;
  const gate = new Promise(resolve => { release = resolve; });
  const provider = http.createServer(async (req, res) => {
    req.resume();
    count++;
    if (broken === 'truncated') return res.writeHead(200, { 'X-Request-ID': 'truncated-image' }).end('{"data":[{');
    if (broken) return res.destroy();
    await gate;
    res.writeHead(200, { 'Content-Type': 'application/json', 'X-Request-ID': 'isolated-supplier-1' });
    res.end(JSON.stringify({ data: [{ b64_json: png.toString('base64') }] }));
  });
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  t.after(() => { release(); provider.closeAllConnections(); provider.close(); });
  f.db.prepare("UPDATE ai_service_configs SET base_url=?, api_protocol='openai' WHERE id=?")
    .run('http://127.0.0.1:' + provider.address().port, f.config.id);
  const drama = (await f.request('POST', '/dramas', { title: '角色图' }, cookie)).body.data;
  const at = new Date().toISOString();
  const character = f.db.prepare('INSERT INTO characters(drama_id,name,polished_prompt,created_at,updated_at) VALUES (?,?,?,?,?)')
    .run(drama.id, 'A', 'blue', at, at).lastInsertRowid;
  const route = '/characters/' + character + '/generate-image';
  const id = randomUUID();
  const post = key => submit(route, { model:'existing-image' }, key);
  const first = await post(id);
  assert.equal(first.status, 200, JSON.stringify(first.body));
  const task = first.body.data.task_id;
  assert.equal(task, first.body.data.image_generation.task_id);
  async function poll(taskId, expected) {
    let data;
    for (let n = 0; n < 120; n++) {
      data = (await f.request('GET','/tasks/'+taskId,undefined,cookie)).body.data;
      if (data?.status === expected) return data;
      if (data?.status === 'failed') break;
      await delay(25);
    }
    assert.fail(JSON.stringify(data));
  }
  await poll(task, 'processing');
  for (let n = 0; n < 100 && !count; n++) await delay(20);
  assert.equal(count, 1, JSON.stringify((await f.request('GET','/tasks/'+task,undefined,cookie)).body));
  assert.equal((await post(id)).body.data.task_id, task);
  assert.equal((await read(id)).body.data.task_id, task);
  assert.equal((await read(id)).body.data.drama_id, drama.id);
  const list = '/tasks?resource_ids=character_' + character + ',scene_1,1';
  const active = (await f.request('GET', list, undefined, cookie)).body.data;
  assert.deepEqual(active.map(t => t.id), [task]);
  assert.equal(active[0].result, undefined);
  // A pre-existing frame prompt uses a numeric storyboard ID, even when a
  // prop shares that ID. The grouped status endpoint must still enforce ACL.
  f.db.prepare("INSERT INTO async_tasks(id, type, status, resource_id, owner_user_id, created_at, updated_at) VALUES (?, 'frame_prompt_generation', 'processing', '1', ?, ?, ?)")
    .run('historic-prompt', f.admin.id, at, at);
  const grouped = (await f.request('GET', list, undefined, cookie)).body.data;
  assert.deepEqual(grouped.map(row => row.type).sort(), ['frame_prompt_generation', 'image_generation']);
  const viewer = auth.createUser(f.db, { username: 'unrelated-member', password: 'fixture-password' }, f.admin.id);
  const other = (await f.request('POST', '/auth/login', { username: viewer.username, password: 'fixture-password' })).cookie;
  assert.deepEqual((await f.request('GET', list, undefined, other)).body.data, []);
  assert.equal((await f.request('GET','/tasks?resource_ids=../',undefined,cookie)).status, 400);
  release();
  const result = JSON.parse((await poll(task, 'completed')).result);
  assert.ok(fs.existsSync(path.join(f.root, 'storage', result.local_path)));
  assert.match(result.image_url, /^\/static\//);
  assert.equal(f.db.prepare('SELECT count(*) n FROM billing_usage_logs').get().n, 1);
  assert.deepEqual(f.db.prepare('SELECT id FROM async_tasks').all().map(row => row.id).sort(), [task, 'historic-prompt'].sort());
  assert.equal(count, 1);
  broken = true;
  const unknown = randomUUID();
  const second = await post(unknown);
  await poll(second.body.data.task_id, 'failed');
  assert.equal(f.db.prepare("SELECT count(*) n FROM billing_reconciliation_cases WHERE status='pending'").get().n, 1);
  await f.restart();
  assert.equal((await post(id)).body.data.task_id, task);
  assert.equal((await post(unknown)).body.data.task_id, second.body.data.task_id);
  assert.equal((await read(id)).body.data.task_status, 'completed');
  assert.equal(f.db.prepare("SELECT count(*) n FROM billing_transactions WHERE type='settlement'").get().n, 1);
  assert.equal(f.db.prepare("SELECT count(*) n FROM billing_transactions WHERE type='void'").get().n, 0);
  assert.equal(count, 2);
  broken = 'truncated';
  const truncated = randomUUID();
  const third = await post(truncated);
  await poll(third.body.data.task_id, 'failed');
  assert.equal((await read(truncated)).body.data.billing_status, 'pending_reconciliation');
  assert.equal(f.db.prepare("SELECT count(*) n FROM billing_reconciliation_cases WHERE provider_request_id='truncated-image' AND status='pending'").get().n, 1);
  assert.equal(count, 3);
});

test('prompt and image stages have one dispatch each and an ambiguous text response stops the next stage', async t => {
  const { f, cookie, submit, read } = await setup(t);
  const image = await sharp({ create: { width: 48, height: 48, channels: 3, background: 'green' } }).png().toBuffer();
  const received = Promise.withResolvers(), waiting = Promise.withResolvers();
  let textCalls = 0, imageCalls = 0, broken = false;
  const provider = http.createServer(async (req, res) => {
    req.resume();
    if (req.url.includes('/chat/completions')) {
      textCalls++;
      received.resolve();
      await waiting.promise;
      if (broken === 'truncated') {
        return res.writeHead(200, { 'Content-Type': 'text/event-stream', 'X-Request-ID': 'truncated-prompt' })
          .end('data: {"choices":[{"delta":{"content":"partial text"}}]}\n\n');
      }
      if (broken) return res.writeHead(502).end();
      const event = { choices: [{ delta: { content: 'A figure in a green jacket' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 12, completion_tokens: 5, total_tokens: 17 } };
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'X-Request-ID': 'fixture-prompt' });
      return res.end('data: ' + JSON.stringify(event) + '\n\ndata: [DONE]\n\n');
    }
    imageCalls++;
    res.writeHead(200, { 'Content-Type': 'application/json', 'X-Request-ID': 'fixture-image' });
    res.end(JSON.stringify({ data: [{ b64_json: image.toString('base64') }] }));
  });
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  t.after(() => { waiting.resolve(); provider.closeAllConnections(); provider.close(); });
  const url = 'http://127.0.0.1:' + provider.address().port;
  f.db.prepare("UPDATE ai_service_configs SET base_url=?,api_protocol='openai' WHERE id=?").run(url, f.config.id);
  const model = 'fixture-text';
  require('../src/services/aiConfigService').createConfig(f.db, f.log, { name: model, service_type: 'text',
    provider: 'fixture', api_protocol: 'openai', base_url: url, endpoint: '/chat/completions',
    api_key: 'fixture-only', model: [model], default_model: model, is_default: true });
  const now = new Date().toISOString();
  for (const meter of ['input_token','output_token']) {
    f.db.prepare('INSERT INTO billing_price_book_items(price_book_id,service_type,model,meter,unit_price_micro,is_free,created_at,updated_at) VALUES(?,?,?,?,?,0,?,?)')
      .run(f.book.id, 'text', model, meter, 1, now, now);
  }
  const project = (await f.request('POST', '/dramas', { title: '多阶段' }, cookie)).body.data;
  const create = () => f.db.prepare('INSERT INTO characters(drama_id,name,appearance,created_at,updated_at) VALUES(?,?,?,?,?)')
    .run(project.id, 'A', 'green', now, now).lastInsertRowid;
  const route = id => '/characters/' + id + '/generate-image';
  const lookup = async (id, expected) => {
    let receipt;
    for (let i=0; i<120; i++) {
      receipt = (await read(id)).body.data;
      if (receipt?.task_status === expected) return receipt;
      if (receipt?.task_status === 'failed') {
        const task = await f.request('GET', '/tasks/' + receipt.task_id, undefined, cookie);
        assert.fail('Unexpected failure: ' + task.body.data.error);
      }
      await delay(25);
    }
    assert.fail(JSON.stringify(receipt));
  };
  const first = randomUUID(), character = create();
  const sent = await submit(route(character), {}, first);
  assert.equal(sent.status, 200);
  await Promise.race([received.promise, delay(2000, null, { ref: false })]);
  assert.equal(textCalls, 1);
  assert.equal(imageCalls, 0);
  assert.equal((await submit(route(character), {}, first)).body.data.task_id, sent.body.data.task_id);
  waiting.resolve();
  await lookup(first, 'completed');
  assert.equal(textCalls, 1);
  assert.equal(imageCalls, 1);
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM billing_transactions WHERE type='settlement'").get().n, 2);

  broken = true;
  const second = randomUUID(), target = create();
  await submit(route(target), {}, second);
  assert.equal((await lookup(second, 'failed')).billing_status, 'pending_reconciliation');
  assert.equal(textCalls, 2);
  assert.equal(imageCalls, 1);
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM billing_reconciliation_cases WHERE status='pending'").get().n, 1);
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM billing_transactions WHERE type='settlement'").get().n, 2);
  broken = 'truncated';
  const third = randomUUID();
  await submit(route(create()), {}, third);
  assert.equal((await lookup(third, 'failed')).billing_status, 'pending_reconciliation');
  assert.equal(f.db.prepare("SELECT count(*) n FROM billing_reconciliation_cases WHERE provider_request_id='truncated-prompt' AND status='pending'").get().n, 1);
  assert.equal(textCalls, 3);
  assert.equal(imageCalls, 1);
});
