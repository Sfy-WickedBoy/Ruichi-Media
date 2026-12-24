'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const fs = require('node:fs');
const path = require('node:path');
const { fork } = require('node:child_process');
const { once } = require('node:events');
const sharp = require('sharp');
const { loadConfig } = require('../src/config');
const auth = require('../src/services/authService');
const billing = require('../src/services/billingService');
const { modelCatalogFixture } = require('./helpers/modelCatalogFixture');

const base = 'https://api.linkcretech.com/v1';
const textModel = 'Engine-9-1';
const imageModel = 'Engine-2-11';
const key = 'fixture-only-linkcredit-key';
const directory = [
  {
    id: textModel,
    supported_api_operations: ['chat_completions', 'messages'],
    capabilities: { status: 'verified', input_modalities: ['text', 'image'], output_modalities: ['text'] },
  },
  { id: 'Engine-8-2', supported_api_operations: ['chat_completions'] },
  {
    id: imageModel,
    supported_api_operations: ['images_generations'],
    capabilities: { status: 'configured', input_modalities: ['text', 'image'], output_modalities: ['image'] },
  },
  { id: 'Engine-2-1', supported_api_operations: ['messages'] },
  {
    id: 'Engine-2-12',
    supported_api_operations: ['images_generations'],
    capabilities: { status: 'unknown', input_modalities: ['text'], output_modalities: ['image'] },
  },
];

async function setup(t) {
  const f = await modelCatalogFixture();
  t.after(() => f.close());
  process.env.MINIDRAMA_PROFILE = 'dev';
  process.env.CFG_STORAGE__TYPE = 'local';
  process.env.CFG_STORAGE__LOCAL_PATH = path.join(f.root, 'storage');
  process.env.CFG_DATABASE__PATH = f.db.name;
  assert.equal(loadConfig().storage.local_path, path.join(f.root, 'storage'));
  const calls = [];
  const responses = [];
  const original = global.fetch;
  t.mock.method(global, 'fetch', async (url, init) => {
    if (new URL(url).hostname === '127.0.0.1') return original(url, init);
    assert.equal(new URL(url).origin, new URL(base).origin);
    assert.equal(init.headers.Authorization, 'Bearer ' + key);
    assert.equal(init.redirect, 'manual');
    calls.push({ url, method: init.method, body: init.body, contentType: init.headers['Content-Type'] });
    if (responses.length) return responses.shift();
    assert.equal(init.method, 'GET');
    assert.equal(url, base + '/models');
    return Response.json({ data: directory }, { headers: { 'X-Request-Id': 'discover-link' } });
  });
  async function login(username) {
    const result = await f.request('POST', '/auth/login', { username, password: 'fixture-password' });
    assert.equal(result.status, 200);
    return async (method, path, body, expected = 200) => {
      const r = await f.request(method, path, body, result.cookie);
      assert.ok(!JSON.stringify(r.body).includes(key));
      assert.equal(r.status, expected, path + ' ' + JSON.stringify(r.body).slice(0, 300));
      return typeof r.body === 'string' ? r.body : r.body.data;
    };
  }
  const admin = await login(f.admin.username);
  const connection = await admin('POST', '/admin/provider-connections', {
    name: '广州 GPT',
    provider: 'linkcredit',
    base_url: base,
    api_key: key,
  });
  const route = '/admin/model-discovery/provider-' + connection.id;
  const user = auth.createUser(f.db, { username: 'lc-creator', password: 'fixture-password' }, f.admin.id);
  const creator = await login(user.username);
  const drama = await creator('POST', '/dramas', { title: '隔离项目' }, 201);
  const models = [textModel, imageModel];
  const importAll = () => admin('POST', route + '/import', { source: 'linkcredit_models', models });
  let book = f.book;
  async function enable(model, { tokenImage = false, firstBook = false, rateOverride = null } = {}) {
    const entry = (await admin('GET', '/admin/model-catalog')).find(row => row.model === model);
    const { service_type, price_template } = entry;
    assert.equal(entry.status, 'draft');
    assert.equal(price_template.provider, 'linkcredit');
    book = await admin(
      'POST',
      '/admin/model-catalog/price-draft',
      {
        model,
        service_type,
        ...(firstBook ? { create_provider_book: true } : { price_book_id: book.id }),
        items: (service_type === 'text' || tokenImage ? price_template.meters : ['image']).map((meter, i) => ({
          meter,
          unit_price:
            rateOverride ?? (service_type === 'text' ? [100, 10, 500][i] : tokenImage ? [100, 300, 50, 500][i] : 1),
          conditions_json: { unit_size: meter === 'image' ? 1 : price_template.unit_size },
        })),
      },
      201
    );
    await admin('POST', '/admin/price-books/' + book.id + '/publish', {
      confirm: true,
      notify_users: false,
      idempotency_key: 'lc-publish-' + model,
      reason: '隔离价目',
    });
    await admin('POST', '/admin/model-catalog', { model, service_type, status: 'active' });
  }
  const submit = (id, expected = 201, extra = {}) =>
    creator(
      'POST',
      '/tools/script_analysis/runs',
      {
        drama_id: drama.id,
        model: textModel,
        idempotency_key: id,
        input: { script: '窗外的风' },
        ...extra,
      },
      expected
    );
  async function finish(path) {
    for (let i = 0; i < 100; i++) {
      const run = await creator('GET', path);
      if (['completed', 'failed'].includes(run.status)) return run;
      await delay(30);
    }
    assert.fail('未完成 ' + path);
  }
  const run = async id => finish('/tool-runs/' + (await submit(id)).id);
  const fund = (amount = 100, id = 'gpt-initial') =>
    admin('POST', '/admin/gpt/allowances', {
      user_ids: [user.id],
      monthly_credits: amount,
      idempotency_key: id,
      reason: '隔离测试',
    });
  const generate = (id, extra = {}, status = 201) =>
    creator(
      'POST',
      '/images',
      {
        model: imageModel,
        idempotency_key: id,
        size: '64x64',
        drama_id: drama.id,
        prompt: '一只蓝色纸船',
        ...extra,
      },
      status
    );
  const image = async (id, extra) => finish('/images/' + (await generate(id, extra)).id);
  return {
    f,
    calls,
    responses,
    login,
    admin,
    connection,
    route,
    creator,
    drama,
    user,
    importAll,
    enable,
    submit,
    finish,
    run,
    fund,
    generate,
    image,
  };
}

test('LinkCredit discovery checks the saved key using only the selected site and returns GPT engines', async t => {
  const { admin, creator, route, calls, responses, connection, importAll } = await setup(t);
  const sources = await admin('GET', '/admin/model-discovery/connections');
  assert.equal(sources.connections.find(row => row.id === route.split('/').at(-1)).source, 'linkcredit_models');
  await admin('POST', route + '/fetch', { source: 'openai' }, 400);
  await creator('POST', route + '/fetch', {}, 403);
  await admin(
    'PATCH',
    '/admin/provider-connections/' + connection.id,
    { base_url: 'https://api-us.linkcretech.com/v1' },
    400
  );
  await admin(
    'PATCH',
    '/admin/provider-connections/' + connection.id,
    { base_url: 'https://api-us.linkcretech.com/v1', api_key: 'Bearer ' + key },
    400
  );
  await admin(
    'PATCH',
    '/admin/provider-connections/' + connection.id,
    { base_url: 'https://api.linkcretech.com.evil.invalid/v1' },
    400
  );
  const result = await admin('POST', route + '/fetch', {});
  assert.equal(result.provider_request_id, 'discover-link');
  assert.equal(result.ignored, 3);
  assert.deepEqual(
    result.models.map(x => [x.id, x.display_name, x.capability]),
    [
      [imageModel, 'GPT Image 2', 'image'],
      [textModel, 'GPT-6.3 Astra', 'text'],
    ]
  );
  for (const models of [[textModel, 'Engine-2-1'], ['gpt-6.3-astra'], ['Engine-2-12']]) {
    await admin('POST', route + '/import', { models }, 400);
  }
  await admin('POST', route + '/import', { models: [textModel, imageModel], capabilities: { [imageModel]: 'text' } }, 400);
  assert.equal(
    (await admin('GET', '/admin/provider-connections')).find(c => c.provider === 'linkcredit').bindings.length,
    0
  );
  assert.equal((await importAll()).added.length, 2);
  assert.equal((await importAll()).skipped, 2);
  const bindings = (await admin('GET', '/admin/provider-connections')).find(c => c.provider === 'linkcredit').bindings;
  assert.deepEqual(
    bindings.map(x => x.service_type),
    ['image', 'text']
  );
  assert.equal(bindings[0].display_names[imageModel], 'GPT Image 2');
  assert.equal(bindings[1].display_names[textModel], 'GPT-6.3 Astra');
  await admin('POST', '/ai-configs/test', { provider: 'linkcredit', base_url: base, api_key: key, model: imageModel }, 400);
  for (const config of bindings) await admin('POST', '/ai-configs/test', { config_id: config.id });
  responses.push(Response.json({ data: directory, request_id: key + '/secret', ResponseMetadata: { RequestId: key } }));
  assert.equal((await admin('POST', route + '/fetch', {})).provider_request_id, null);
  responses.push(new Response(null, { status: 302, headers: { Location: 'https://different.invalid/v1' } }));
  await admin('POST', route + '/fetch', {}, 400);
  assert.deepEqual(
    calls.map(call => call.method),
    ['GET', 'GET', 'GET', 'GET', 'GET']
  );
});

const usage = { prompt_tokens: 1000, prompt_tokens_details: { cached_tokens: 200 }, completion_tokens: 100 };
function stream(id, events, done = true) {
  const parts = events.map(event => 'data: ' + JSON.stringify(event) + '\r\n\r\n');
  if (done) parts.push('data: [DONE]');
  const bytes = Buffer.from(parts.join(''));
  const split = bytes.findIndex(x => x > 224) + 1 || 1;
  return new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(bytes.subarray(0, split));
        controller.enqueue(bytes.subarray(split));
        controller.close();
      },
    }),
    { headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'X-Request-Id': id } }
  );
}
const chunk = { id: 'completion-not-request-id', choices: [{ delta: { content: '{"overview":"风起"}' } }] };

test('LinkCredit billed text uses the actual Engine ID, streamed usage and a single reservation across retries and restart', async t => {
  const { f, admin, creator, responses, calls, submit, run, fund, importAll, enable } = await setup(t);
  await importAll();
  await admin('POST', '/admin/model-catalog', { model: textModel, service_type: 'text', status: 'active' }, 400);
  await submit('unlisted', 400);
  await enable(textModel);
  const config = (await admin('GET', '/admin/provider-connections'))
    .find(c => c.provider === 'linkcredit')
    .bindings.find(c => c.service_type === 'text');
  await admin('PUT', '/ai-configs/' + config.id, { settings: JSON.stringify({ max_tokens: 256 }) });
  const choices = await creator('GET', '/ai-configs?service_type=text&selectable=true');
  assert.equal(choices.find(row => row.id === config.id).display_names[textModel], 'GPT-6.3 Astra');
  await submit('no-balance', 400);
  assert.equal(calls.length, 1);
  await fund();
  responses.push(
    stream('req-chat', [{ choices: [{ delta: { reasoning_content: 'internal' } }] }, chunk, { choices: [], usage }])
  );
  const done = await run('first');
  assert.equal(done.status, 'completed', done.error_msg);
  assert.equal(done.output.overview, '风起');
  assert.equal(done.streamed_text, '{"overview":"风起"}');
  assert.equal(calls.length, 2);
  const sent = calls[1];
  assert.equal(sent.url, base + '/chat/completions');
  const payload = JSON.parse(sent.body);
  assert.deepEqual(Object.keys(payload).sort(), ['max_completion_tokens', 'messages', 'model', 'stream', 'stream_options']);
  assert.equal(payload.model, textModel);
  assert.equal(payload.max_completion_tokens, 256);
  assert.equal(payload.stream, true);
  assert.deepEqual(payload.stream_options, { include_usage: true });
  const logs = async () => (await creator('GET', '/billing/usage')).items;
  const [entry] = await logs();
  assert.equal(entry.provider_request_id, 'req-chat');
  assert.equal(entry.snapshot.usage.output_token, 256);
  assert.equal(entry.charged_micro, 1320);
  assert.deepEqual(JSON.parse(entry.usage_json), { input_token: 800, cache_token: 200, output_token: 100 });
  assert.equal((await submit('first')).id, done.id);
  await f.restart();
  assert.equal((await creator('GET', '/tool-runs/' + done.id)).status, 'completed');
  assert.equal((await submit('first')).id, done.id);
  assert.deepEqual(
    (await logs()).map(row => row.id),
    [entry.id]
  );
  assert.equal(calls.length, 2);
});

test('LinkCredit preserves uncertain calls, rejects incomplete streams and releases explicit rejections without retry', async t => {
  const { f, responses, calls, run, fund, importAll, enable } = await setup(t);
  await importAll();
  await enable(textModel);
  await fund();
  responses.push(
    Response.json({ error: { code: 'budget_exceeded', message: key } }, { status: 402 }),
    stream('stream-error', [chunk, { error: { code: 'engine_service_unavailable', message: key } }]),
    stream('cut-short', [chunk], false),
    stream('usage-missing', [chunk])
  );
  const rejected = await run('rejected');
  assert.equal(rejected.status, 'failed');
  assert.match(rejected.error_msg, /budget_exceeded/);
  assert.ok(
    f.db
      .prepare("SELECT 1 FROM billing_transactions WHERE authorization_id=? AND type='void'")
      .get(rejected.billing_authorization_id)
  );
  for (const id of ['stream-error', 'cut-short', 'usage-missing']) {
    const result = await run(id);
    assert.equal(result.status, id === 'usage-missing' ? 'completed' : 'failed');
    const record = f.db
      .prepare('SELECT * FROM billing_reconciliation_cases WHERE authorization_id=?')
      .get(result.billing_authorization_id);
    assert.equal(record?.provider_request_id, id);
    assert.equal(record.status, 'pending');
  }
  assert.equal(calls.filter(call => call.method === 'POST').length, 4);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM billing_usage_logs').get().n, 0);
});

async function picture(id, measured) {
  const bytes = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#175af8' } })
    .png()
    .toBuffer();
  return Response.json(
    {
      data: [{ b64_json: bytes.toString('base64') }],
      usage: measured ?? { input_tokens: 30, output_tokens: 44, total_tokens: 74 },
    },
    { headers: { 'X-Request-Id': id } }
  );
}

test('LinkCredit GPT Image persists one verified local file, uses multipart edits and restores without resubmission', async t => {
  const { f, admin, creator, responses, calls, image, generate, importAll, enable, fund } = await setup(t);
  await importAll();
  await enable(imageModel);
  await fund();
  const history = f.db.prepare('SELECT model,default_model,provider FROM ai_service_configs WHERE id=?').get(f.config.id);
  const quote = await creator('POST', '/billing/resource-image-quotes', { model: imageModel, count: 1 });
  assert.equal(quote.amount, 1);
  await generate('multiple', { n: 2 }, 400);
  await generate('excess', { reference_images: Array(17).fill('test.png') }, 400);
  responses.push(await picture('req-image'), await picture('req-edit'), await picture('req-multi'));
  const first = await image('plain');
  assert.equal(first.status, 'completed', first.error_msg);
  assert.equal(first.provider, 'linkcredit');
  assert.equal(first.image_url, '/static/' + first.local_path);
  assert.equal(calls.at(-1).url, base + '/images/generations');
  assert.deepEqual(JSON.parse(calls.at(-1).body), { model: imageModel, prompt: '一只蓝色纸船', size: '1024x1024', n: 1 });
  const file = path.join(f.root, 'storage', first.local_path);
  assert.equal((await sharp(fs.readFileSync(file)).metadata()).format, 'png');
  assert.equal((await generate('plain', {}, 200)).id, first.id);
  await generate('ambiguous', { image_url: first.image_url, reference_images: [first.local_path] }, 400);
  const one = await image('edit', { image_url: first.image_url });
  assert.equal(one.status, 'completed', one.error_msg);
  const multi = await image('multi', {
    reference_images: [first.local_path, one.local_path],
    service_type: 'storyboard_image',
  });
  assert.equal(multi.status, 'completed', multi.error_msg);
  for (let count = 1; count <= 2; count++) {
    const call = calls[1 + count];
    assert.equal(call.url, base + '/images/edits');
    const form = await new Response(call.body, { headers: { 'content-type': call.contentType } }).formData();
    assert.equal(form.get('model'), imageModel);
    if (count === 1) assert.equal(form.get('prompt'), '一只蓝色纸船');
    else assert.match(form.get('prompt'), /^一只蓝色纸船[\s\S]+split panels/);
    const refs = form.getAll(count === 1 ? 'image' : 'image[]');
    assert.equal(refs.length, count);
    assert.equal(refs[0].type, 'image/png');
    assert.deepEqual(Buffer.from(await refs[0].arrayBuffer()), fs.readFileSync(file));
  }
  const charges = (await creator('GET', '/billing/usage')).items;
  assert.deepEqual(charges.map(r => r.provider_request_id).sort(), ['req-edit', 'req-image', 'req-multi']);
  assert.ok(charges.every(row => row.charged_micro === 10000 && JSON.parse(row.usage_json).image === 1));
  const cost = f.db
    .prepare(
      'SELECT r.usage_json FROM cost_calls c JOIN cost_revisions r ON r.id=c.latest_revision_id WHERE c.provider_request_id=?'
    )
    .get('req-image');
  assert.deepEqual(JSON.parse(cost.usage_json), { input_token: 30, output_token: 44, image: 1 });
  assert.equal(
    (await admin('GET', '/admin/model-catalog')).find(row => row.model === imageModel).display_name,
    'GPT Image 2'
  );
  await f.restart();
  assert.deepEqual(
    f.db.prepare('SELECT model,default_model,provider FROM ai_service_configs WHERE id=?').get(f.config.id),
    history
  );
  assert.equal((await creator('GET', '/images/' + first.id)).local_path, first.local_path);
  assert.ok(fs.existsSync(file));
  assert.equal((await generate('plain', {}, 200)).id, first.id);
  assert.equal((await creator('GET', '/billing/usage')).items.length, 3);
  assert.equal(calls.length, 4);
});

test('LinkCredit tool edits use the uploaded project asset verbatim and preserve native output through history and library reload', async t => {
  const { f, creator, admin, drama, calls, image, responses, importAll, enable, fund } = await setup(t);
  await importAll();
  await enable(imageModel);
  await fund();
  const bytes = await sharp({ create: { width: 96, height: 96, channels: 3, background: '#fbeacf' } })
    .png()
    .toBuffer();
  const form = new FormData();
  form.append('file', new Blob([bytes], { type: 'image/png' }), 'paper.png');
  form.append('name', '白色纸船.png');
  form.append('drama_id', String(drama.id));
  const { asset } = await creator('POST', '/media/upload', form, 201);
  const library = async () => (await creator('GET', '/assets?type=image&scope=project&drama_id=' + drama.id)).items;
  const selected = (await library()).find(row => row.id === asset.id);
  assert.ok(selected.local_path);
  assert.equal(selected.processing_status, 'ready');
  await f.restart();
  const edited = await picture('native-edit');
  const expected = Buffer.from((await edited.clone().json()).data[0].b64_json, 'base64');
  responses.push(Response.json({ data: directory }), edited, await picture('sized-edit'));
  const input = { source_context: 'single_image_tool', image_url: selected.local_path, size: undefined };
  const result = await image('asset-edit', input);
  assert.equal(result.status, 'completed', result.error_msg);
  const call = calls.at(-1);
  assert.equal(call.url, base + '/images/edits');
  const sent = await new Response(call.body, { headers: { 'Content-Type': call.contentType } }).formData();
  assert.deepEqual(Buffer.from(await sent.get('image').arrayBuffer()), bytes);
  const local = key => fs.readFileSync(path.join(f.root, 'storage', key));
  assert.deepEqual(local(result.local_path), expected);
  const saved = await creator('POST', '/assets/import/image/' + result.id, {}, 201);
  assert.equal(saved.local_path, result.local_path);
  const history = async (query = '') => (await creator('GET', '/images?tool_only=1' + query)).items;
  assert.deepEqual(
    (await history()).map(r => r.id),
    [result.id]
  );
  assert.equal((await history('&drama_id=' + drama.id))[0].local_path, result.local_path);
  const other = await creator('POST', '/dramas', { title: '独立画面' }, 201);
  assert.deepEqual(await history('&drama_id=' + other.id), []);
  assert.deepEqual((await admin('GET', '/images?tool_only=1')).items, []);
  assert.deepEqual((await creator('GET', '/images?drama_id=0')).items, []);
  const sized = await image('sized-edit', { ...input, size: '128x72' });
  assert.equal(sized.status, 'completed', sized.error_msg);
  const { width, height } = await sharp(local(sized.local_path)).metadata();
  assert.deepEqual([width, height], [128, 72]);
  await f.restart();
  assert.ok((await history()).some(row => row.id === result.id && row.status === 'completed'));
  const assets = await library();
  assert.deepEqual(local(assets.find(row => row.id === asset.id).local_path), bytes);
  assert.deepEqual(local(assets.find(row => row.id === saved.id).local_path), expected);
  assert.equal((await creator('GET', '/billing/usage')).items.length, 2);
  assert.equal(calls.filter(call => call.method === 'POST').length, 2);
});

test('LinkCredit never completes from signed URLs, bad images or uncertain delivery, even after restart', async t => {
  const { f, responses, calls, image, generate, fund, importAll, enable } = await setup(t);
  await importAll();
  await enable(imageModel);
  await fund();
  await generate('private', { reference_images: ['../test.db'] }, 400);
  await generate('external', { image_url: 'https://not-local.invalid/temp.png?token=private' }, 400);
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM billing_transactions WHERE type='authorization'").get().n, 0);
  assert.equal(calls.length, 1);
  responses.push(
    Response.json({ request_id: 'req-url', data: [{ url: 'https://untrusted.invalid/temp?token=private' }] }),
    Response.json({ request_id: 'req-invalid', data: [{ b64_json: Buffer.from('invalid').toString('base64') }] }),
    Response.json(
      { error: { message: key, code: 'image_response_too_large' } },
      {
        status: 502,
        headers: { 'X-Should-Retry': 'false', 'X-Request-Id': 'req-oversize' },
      }
    )
  );
  for (const id of ['url', 'invalid', 'oversize']) {
    const record = await image(id);
    assert.equal(record.status, 'failed');
    assert.ok(!record.image_url && !record.local_path);
    assert.ok(!JSON.stringify(record).includes('untrusted.invalid'));
    assert.equal((await generate(id, {}, 200)).id, record.id);
  }
  await f.restart();
  assert.deepEqual(
    f.db
      .prepare(
        "SELECT provider_request_id FROM billing_reconciliation_cases WHERE status='pending' ORDER BY provider_request_id"
      )
      .all()
      .map(r => r.provider_request_id),
    ['req-invalid', 'req-oversize', 'req-url']
  );
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM billing_transactions WHERE type='void'").get().n, 0);
  assert.equal(calls.length, 4);
});

test('LinkCredit vision uses the authorized local image, selected engine and actual usage', async t => {
  const { f, admin, creator, drama, route, importAll, enable, fund, responses, calls, finish } = await setup(t);
  await importAll();
  await enable(textModel);
  await fund();
  const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#abc' } })
    .png()
    .toBuffer();
  fs.mkdirSync(path.join(f.root, 'storage'), { recursive: true });
  fs.writeFileSync(path.join(f.root, 'storage', 'boat.png'), png);
  const at = new Date().toISOString();
  const asset = f.db
    .prepare(
      `INSERT INTO assets (drama_id, name, type, url, local_path, file_size, mime_type, created_at, updated_at)
    VALUES (?, '纸船', 'image', '', 'boat.png', ?, 'image/png', ?, ?)`
    )
    .run(drama.id, png.length, at, at);
  const args = {
    model: textModel,
    drama_id: drama.id,
    input: { language: 'zh' },
    assets: [{ asset_id: asset.lastInsertRowid }],
  };
  const send = async id =>
    finish(
      '/tool-runs/' +
        (
          await creator(
            'POST',
            '/tools/reverse_prompt/runs',
            {
              ...args,
              idempotency_key: id,
            },
            201
          )
        ).id
    );
  await creator('POST', '/tools/reverse_prompt/runs', { ...args, idempotency_key: 'bad-asset', assets: [] }, 400);
  responses.push(
    Response.json(
      { choices: [{ message: { content: '湖面上的纸船' } }], usage },
      { headers: { 'X-Request-Id': 'req-vision' } }
    )
  );
  const run = await send('vision');
  assert.equal(run.status, 'completed', run.error_msg);
  assert.equal(run.output.prompt, '湖面上的纸船');
  const body = JSON.parse(calls.at(-1).body);
  assert.equal(body.model, textModel);
  assert.equal(body.messages.at(-1).content[1].image_url.url, 'data:image/png;base64,' + png.toString('base64'));
  assert.equal(body.stream, undefined);
  assert.equal(body.temperature, undefined);
  assert.ok(body.max_completion_tokens > 0);
  const logs = (await creator('GET', '/billing/usage')).items;
  assert.equal(logs.length, 1);
  assert.equal(logs[0].provider_request_id, 'req-vision');
  // A catalog refresh revoking image input must prevent a second upload.
  responses.push(
    Response.json({
      data: [{ ...directory[0], capabilities: { ...directory[0].capabilities, input_modalities: ['text'] } }],
    })
  );
  await admin('POST', route + '/fetch', {});
  const blocked = await send('no-vision');
  assert.equal(blocked.status, 'failed');
  assert.match(blocked.error_msg, /图片输入/);
  assert.equal(calls.filter(call => call.method === 'POST').length, 1);
});

test('LinkCredit enforces tenant bindings, credential readiness and actual catalog access', async t => {
  const { f, admin, creator, user, importAll, enable, fund, calls, submit, run, responses } = await setup(t);
  await importAll();
  await enable(textModel);
  await fund();
  const tenants = require('../src/services/tenantService');
  const group = tenants.writeTenant(f.db, f.admin.id, { name: '独立项目组' });
  tenants.setMember(f.db, group.id, user.id);
  const config = (await admin('GET', '/admin/provider-connections'))
    .find(c => c.provider === 'linkcredit')
    .bindings.find(c => c.service_type === 'text');
  const visible = async () =>
    (await creator('GET', '/ai-configs?service_type=text&selectable=true')).some(c => c.model.includes(textModel));
  assert.equal(await visible(), false);
  await submit('no-key', 400);
  const book = billing.listPriceBooks(f.db).find(b => b.status === 'published' && b.items.some(i => i.model === textModel));
  tenants.replaceBindings(f.db, group.id, { ai_config_ids: [], price_book_id: book.id });
  assert.equal(await visible(), false);
  await submit('unbound', 400);
  const wrong = billing.savePriceBook(f.db, f.admin.id, {
    name: '其他模型价格',
    status: 'published',
    provider: 'linkcredit',
    items: [{ service_type: 'image', model: imageModel, meter: 'image', unit_price: 1 }],
  });
  tenants.replaceBindings(f.db, group.id, { ai_config_ids: [config.id], price_book_id: wrong.id });
  assert.equal(await visible(), false);
  await submit('wrong-book', 400);
  assert.equal(calls.length, 1);
  tenants.replaceBindings(f.db, group.id, { ai_config_ids: [config.id], price_book_id: book.id });
  assert.equal(await visible(), true);
  responses.push(stream('group-ok', [chunk, { usage }]));
  const result = await run('has-access');
  assert.equal(result.status, 'completed', result.error_msg);
  assert.equal(calls.filter(call => call.method === 'POST').length, 1);
});

test('LinkCredit releases the reservation if the tenant loses the model during catalog refresh', async t => {
  const { f, user, creator, admin, route, importAll, enable, fund, calls, submit, finish, responses } = await setup(t);
  await importAll();
  await enable(textModel);
  await fund();
  const tenants = require('../src/services/tenantService');
  const group = tenants.writeTenant(f.db, f.admin.id, { name: '复核权限' });
  tenants.setMember(f.db, group.id, user.id);
  const config = (await admin('GET', '/admin/provider-connections'))
    .find(c => c.provider === 'linkcredit')
    .bindings.find(c => c.service_type === 'text');
  const book = billing.listPriceBooks(f.db).find(b => b.status === 'published' && b.items.some(i => i.model === textModel));
  tenants.replaceBindings(f.db, group.id, { ai_config_ids: [config.id], price_book_id: book.id });
  responses.push(new Response(null, { status: 503 }));
  await admin('POST', route + '/fetch', {}, 400);
  const gate = Promise.withResolvers();
  responses.push(gate.promise);
  let run;
  try {
    run = await submit('withdraw-binding');
    for (let i = 0; responses.length && i < 100; i++) await delay(20);
    assert.equal(responses.length, 0);
    tenants.replaceBindings(f.db, group.id, { ai_config_ids: [], price_book_id: book.id });
  } finally {
    gate.resolve(Response.json({ data: directory }));
  }
  const failed = await finish('/tool-runs/' + run.id);
  assert.equal(failed.status, 'failed');
  assert.match(failed.error_msg, /项目组/);
  assert.deepEqual(
    calls.map(c => c.method),
    ['GET', 'GET', 'GET']
  );
  const items = (await creator('GET', '/billing/transactions')).items;
  assert.equal(items.filter(r => r.type === 'void' && r.authorization_id === run.billing_authorization_id).length, 1);
});

// Boot the actual application twice on a consistent copy taken while two
// POSTs and a read-only directory refresh were in flight. No vendor network
// is available to the child, even if a worker attempts to resume a request.
test(
  'LinkCredit process recovery preserves history, reconciles submissions and releases only the unsent request',
  { timeout: 45000 },
  async t => {
    const { f, creator, submit, generate, admin, route, user, run, fund, responses, importAll, enable, finish } =
      await setup(t);
    await importAll();
    await enable(textModel);
    await enable(imageModel);
    await fund();
    responses.push(stream('saved-history', [chunk, { usage }]));
    const history = await run('history');
    assert.equal(history.status, 'completed');
    const [priorUsage] = (await creator('GET', '/billing/usage')).items;
    const root = fs.mkdtempSync(path.join(f.root, 'restart-'));
    const dbPath = path.join(root, 'recovery.db');
    const held = [];
    async function hold(submitRequest) {
      const pause = Promise.withResolvers();
      held.push(pause);
      responses.push(pause.promise);
      const record = await submitRequest();
      for (let i = 0; responses.length && i < 100; i++) await delay(20);
      assert.equal(responses.length, 0);
      return record;
    }
    let chat, image, beforeDispatch;
    try {
      chat = await hold(() => submit('in-flight-text'));
      image = await hold(() => generate('in-flight-image'));
      // An explicit discovery failure invalidates the cached model list.
      responses.push(new Response(null, { status: 503 }));
      await admin('POST', route + '/fetch', {}, 400);
      beforeDispatch = await hold(() => submit('pending-discovery'));
      await f.db.backup(dbPath);
    } finally {
      for (const gate of held) gate.resolve(Response.json({ error: { code: 'fixture_end' } }, { status: 403 }));
    }
    await Promise.all([
      finish('/tool-runs/' + chat.id),
      finish('/images/' + image.id),
      finish('/tool-runs/' + beforeDispatch.id),
    ]);
    fs.writeFileSync(
      path.join(root, 'config.yaml'),
      JSON.stringify({
        app: { name: 'LinkCredit restart', language: 'zh' },
        server: {},
        database: { path: dbPath, type: 'sqlite' },
        storage: { type: 'local', local_path: path.join(root, 'storage') },
        payments: { enabled: false },
      })
    );
    fs.writeFileSync(path.join(root, 'empty.env'), '');
    const guard = path.join(root, 'offline.cjs');
    fs.writeFileSync(
      guard,
      "global.fetch = async () => { require('node:fs').writeFileSync('unexpected-request','1'); throw Error('offline fixture') }"
    );
    let firstCases;
    for (let i = 0; i < 2; i++) {
      const child = fork(path.join(__dirname, 'helpers/appHttpProcess.js'), [], {
        cwd: root,
        windowsHide: true,
        execArgv: ['--require', guard],
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
        env: {
          PATH: process.env.PATH,
          SystemRoot: process.env.SystemRoot,
          NODE_ENV: 'test',
          MINIDRAMA_PROFILE: 'dev',
          MINIDRAMA_ENV_FILE: path.join(root, 'empty.env'),
          INITIAL_ADMIN_USERNAME: 'catalog-admin',
          INITIAL_ADMIN_PASSWORD: 'fixture-password',
        },
      });
      let errors = '';
      child.stdout.resume();
      child.stderr.on('data', part => {
        errors += part;
      });
      try {
        const { port } = await Promise.race([
          once(child, 'message').then(([value]) => value),
          once(child, 'exit').then(() => {
            throw new Error(errors || 'Application stopped');
          }),
        ]);
        const url = 'http://127.0.0.1:' + port + '/api/v1';
        async function reader(username) {
          const login = await fetch(url + '/auth/login', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ username, password: 'fixture-password' }),
          });
          assert.equal(login.status, 200);
          const cookie = login.headers.get('set-cookie').split(';')[0];
          return async (route, body) => {
            const res = await fetch(
              url + route,
              body
                ? { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(body) }
                : { headers: { cookie } }
            );
            assert.equal(res.status, 200, route);
            return (await res.json()).data;
          };
        }
        const read = await reader(user.username);
        const manage = await reader(f.admin.username);
        assert.equal((await read('/tool-runs/' + history.id)).output.overview, history.output.overview);
        assert.deepEqual(
          (await read('/billing/usage')).items.map(row => row.id),
          [priorUsage.id]
        );
        for (const record of [await read('/images/' + image.id), await read('/tool-runs/' + chat.id)]) {
          assert.equal(record.status, 'failed');
          assert.match(record.error_msg, /待对账/);
        }
        assert.equal((await read('/tasks/' + image.task_id)).status, 'failed');
        assert.match((await read('/tool-runs/' + beforeDispatch.id)).error_msg, /已释放/);
        const transactions = (await read('/billing/transactions')).items;
        assert.deepEqual(
          transactions.filter(r => r.type === 'void').map(r => r.authorization_id),
          [beforeDispatch.billing_authorization_id]
        );
        const reconciliations = await manage('/admin/billing-reconciliations');
        const cases = reconciliations.items || reconciliations;
        assert.deepEqual(cases.map(row => row.service_type).sort(), ['image', 'text']);
        assert.ok(cases.every(row => row.status === 'pending'));
        const pending = await manage('/admin/gpt/usage');
        const submitted = pending.items.find(r => r.status === 'pending' && r.call_id);
        assert.ok(submitted);
        assert.equal(submitted.usage, null);
        if (!i) {
          const paid = await manage('/admin/gpt/payments', {
            period: pending.period,
            items: [
              { call_id: submitted.call_id, provider_request_id: submitted.provider_request_id, paid_yuan: '0.00123' },
            ],
          });
          assert.equal(paid.count, 1);
        }
        const settledCosts = (await manage('/admin/gpt/usage')).items.filter(row => row.paid_yuan != null);
        assert.equal(settledCosts.length, 1);
        assert.equal(settledCosts[0].paid_yuan, 0.00123);
        assert.equal(settledCosts[0].status, 'pending');
        assert.equal(settledCosts[0].charged, null);
        const caseIds = cases.map(row => row.id).sort();
        if (!i) firstCases = caseIds;
        else assert.deepEqual(caseIds, firstCases);
        assert.equal(fs.existsSync(path.join(root, 'unexpected-request')), false);
      } finally {
        if (child.exitCode == null && !child.signalCode) {
          const exit = once(child, 'exit');
          child.kill();
          await exit;
        }
      }
    }
  }
);

test('LinkCredit project script, character asset and board image retain distinct attribution and local output', async t => {
  const { f, creator, drama, responses, calls, finish, fund, importAll, enable } = await setup(t);
  await importAll();
  await enable(textModel);
  await enable(imageModel);
  await fund();
  responses.push(
    stream('project-story', [
      {
        choices: [
          {
            delta: {
              content: '[{"episode":1,"title":"湖心","content":"纸船漂过湖心。"}]',
            },
          },
        ],
      },
      { usage },
    ]),
    await picture('project-character'),
    await picture('board-edit')
  );
  const task = await creator('POST', '/generation/story', {
    model: textModel,
    drama_id: drama.id,
    premise: '河畔',
    idempotency_key: 'project-story',
  });
  const story = await finish('/tasks/' + task.task_id);
  assert.equal(story.status, 'completed', story.error || story.message);
  const at = new Date().toISOString();
  const id = f.db
    .prepare('INSERT INTO characters(drama_id,name,polished_prompt,created_at,updated_at) VALUES (?,?,?,?,?)')
    .run(drama.id, '林舟', '角色设计图，白衬衫', at, at).lastInsertRowid;
  const generated = await creator('POST', '/characters/' + id + '/generate-image', {
    model: imageModel,
    idempotency_key: 'character-image',
  });
  const actor = await finish('/images/' + generated.image_generation.id);
  assert.equal(actor.status, 'completed', actor.error_msg);
  assert.equal(actor.provider, 'linkcredit');
  assert.equal(actor.image_url, '/static/' + actor.local_path);
  assert.ok(fs.existsSync(path.join(f.root, 'storage', actor.local_path)));
  const board = await creator('POST', '/creative-boards', { name: '测试画布' }, 201);
  const draft = {
    source_context: 'creative_board',
    board_id: board.id,
    draft_node_id: 'draft:boat',
    idempotency_key: 'board-image',
    model: imageModel,
    prompt: '湖心',
    aspect_ratio: '1:1',
    reference_sources: [{ source_type: 'image_generation', source_id: actor.id }],
  };
  const created = await creator('POST', '/images', draft, 201);
  const edit = await finish('/images/' + created.id);
  assert.equal(edit.status, 'completed', edit.error_msg);
  assert.equal(edit.image_url, '/static/' + edit.local_path);
  assert.ok(fs.existsSync(path.join(f.root, 'storage', edit.local_path)));
  assert.deepEqual(
    calls.filter(call => call.method === 'POST').map(call => call.url),
    ['/chat/completions', '/images/generations', '/images/edits'].map(endpoint => base + endpoint)
  );
  const logs = (await creator('GET', '/billing/usage')).items;
  assert.equal(logs.length, 3);
  for (const [id, kind] of [
    ['project-story', 'story_generation'],
    ['project-character', 'image_generation'],
    ['board-edit', 'creative_board'],
  ]) {
    const record = logs.find(row => row.provider_request_id === id);
    assert.equal(record.source_kind, kind);
    assert.equal(record.drama_id, kind === 'creative_board' ? null : drama.id);
  }
  await f.restart();
  assert.equal((await creator('GET', '/dramas/' + drama.id)).episodes[0].script_content, '纸船漂过湖心。');
  assert.equal((await creator('GET', '/characters/' + id)).character.local_path, actor.local_path);
  assert.equal((await creator('POST', '/images', draft)).id, edit.id);
  assert.equal((await creator('GET', '/images/' + edit.id)).local_path, edit.local_path);
  assert.deepEqual((await creator('GET', '/images?tool_only=1')).items, []);
  assert.equal((await creator('GET', '/images')).items.length, 2);
  assert.equal(calls.length, 4);
});

test('GPT allowances are idempotent, private, equal by batch and cannot spend personal or enterprise credits', async t => {
  const { f, creator, admin, user, login, importAll, enable, submit, responses, calls, run, fund } = await setup(t);
  const second = auth.createUser(f.db, { username: 'gpt-other', password: 'fixture-password' }, f.admin.id);
  const other = await login(second.username);
  await importAll();
  await enable(textModel, { firstBook: true });
  await admin('POST', '/admin/users/' + user.id + '/balance-adjustments', {
    amount_credits: 500,
    reason: '普通额度',
    idempotency_key: 'other-funding',
  });
  const normal = await creator('GET', '/billing/me');
  assert.equal(normal.balance, 500);
  assert.equal(normal.gpt, undefined);
  await submit('no-personal-fallback', 400);
  await creator('POST', '/admin/gpt/allowances', {}, 403);
  await creator('GET', '/admin/gpt/usage', undefined, 403);
  const period = (await admin('GET', '/admin/gpt')).period;
  const grant = {
    period,
    user_ids: [user.id, second.id],
    monthly_credits: '10000',
    reason: '项目组统一月额度',
    idempotency_key: 'equal-month',
  };
  const set = (extra = {}, expected = 200) => admin('POST', '/admin/gpt/allowances', { ...grant, ...extra }, expected);
  await set({ user_ids: [user.id, 999999] }, 400);
  assert.equal((await creator('GET', '/billing/me')).gpt, undefined);
  await set({ monthly_credits: '-10' }, 400);
  const result = await set();
  assert.equal(result.count, 2);
  assert.equal((await set()).reused, true);
  await set({ monthly_credits: 2 }, 400);
  assert.equal((await other('GET', '/billing/me')).gpt.available, 10000);
  assert.equal((await creator('GET', '/billing/me')).gpt.points_per_yuan, 100);
  responses.push(
    stream('req-gpt-1', [
      chunk,
      { usage: { ...usage, completion_tokens_details: { reasoning_tokens: 48 }, other: 'sensitive' } },
    ])
  );
  const job = await run('wallet-text');
  assert.equal(job.status, 'completed', job.error_msg);
  const me = await creator('GET', '/billing/me');
  assert.equal(me.available, 500);
  assert.equal(me.gpt.available, 9999.868);
  assert.equal(me.gpt.total_consumed, 0.132);
  assert.equal(me.gpt.frozen, 0);
  assert.equal((await other('GET', '/billing/gpt?user_id=' + user.id)).items.length, 0);
  const mine = await creator('GET', '/billing/gpt?user_id=' + second.id);
  assert.equal(mine.items.length, 1);
  assert.equal(mine.items[0].total_tokens, 1100);
  assert.equal(mine.items[0].charged, 0.132);
  assert.equal(mine.items[0].estimated_yuan, undefined);
  assert.equal(mine.items[0].provider_request_id, undefined);
  const details = await admin('GET', '/admin/gpt/usage?user_id=' + user.id);
  assert.equal(details.items[0].reported_usage.completion_tokens_details.reasoning_tokens, 48);
  assert.equal(JSON.stringify(details).includes('sensitive'), false);
  assert.equal(details.items[0].list_yuan, 0.00132);
  assert.equal(details.items[0].pay_percent, period <= '2027-01' ? 70 : 85);
  assert.equal(details.items[0].status, 'settled');
  await set({ idempotency_key: 'bad-reduction', monthly_credits: 0, user_ids: [second.id, user.id] }, 400);
  assert.equal((await other('GET', '/billing/me')).gpt.available, 10000);
  await fund(6000, 'changed');
  assert.equal((await creator('GET', '/billing/me')).gpt.available, 5999.868);
  await f.restart();
  assert.equal((await creator('GET', '/billing/me')).gpt.available, 5999.868);
  assert.equal((await admin('GET', '/admin/gpt')).items.find(a => a.id === user.id).total_tokens, 1100);
  assert.equal(calls.filter(call => call.method === 'POST').length, 1);
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM billing_transactions WHERE reference_type='gpt_allowance'").get().n, 3);
});

test('Image token billing separates text, reference, cache and output. Statement adjustments never change member credits', async t => {
  const { creator, admin, user, enable, fund, importAll, image, generate, responses, drama, f } = await setup(t);
  await importAll();
  await enable(imageModel, { tokenImage: true, firstBook: true });
  await fund(100);
  const quoted = await creator('POST', '/billing/resource-image-quotes', {
    model: imageModel,
    count: 3,
    image_input_count: 1,
  });
  assert.equal(quoted.account_scope, 'gpt');
  assert.equal(quoted.amount, 3.6864);
  const first = { input_tokens: 50, output_tokens: 196, total_tokens: 246 };
  const data = {
    input_tokens: 1119,
    input_tokens_details: { text_tokens: 95, image_tokens: 1024, cached_tokens: 0 },
    output_tokens: 229,
    output_tokens_details: { image_tokens: 229 },
    total_tokens: 1348,
  };
  responses.push(await picture('req-base', first), await picture('req-user-edit', data));
  const plain = await image('new-image');
  assert.equal(plain.status, 'completed', plain.error_msg);
  const edit = await image('new-edit', { image_url: plain.local_path, source_context: 'single_image_tool' });
  assert.equal(edit.status, 'completed', edit.error_msg);
  assert.equal(
    (await generate('new-edit', { image_url: plain.local_path, source_context: 'single_image_tool' }, 200)).id,
    edit.id
  );
  const list = () => admin('GET', '/admin/gpt/usage?drama_id=' + drama.id + '&user_id=' + user.id);
  const rows = await list();
  assert.equal(rows.items.length, 2);
  const getEdit = result => result.items.find(x => x.provider_request_id === 'req-user-edit');
  assert.deepEqual(rows.models, [{ engine: imageModel, model: 'GPT Image 2' }]);
  assert.equal(rows.account.total_consumed, 0.5342);
  assert.equal(rows.period, rows.current_period);
  await creator('GET', '/admin/gpt/usage.csv', undefined, 403);
  const csv = await admin('GET', '/admin/gpt/usage.csv?keyword=req-user-edit');
  assert.ok(csv.startsWith('"账期","提交时间（北京时间）"'));
  assert.match(csv, /"95","1024","0","229","1348","0.004312"/);
  assert.match(csv, /req-user-edit/);
  assert.doesNotMatch(csv, /req-base/);
  const entry = getEdit(rows);
  assert.deepEqual(entry.usage, { input_token: 95, input_image_token: 1024, cache_token: 0, output_token: 229 });
  assert.equal(entry.total_tokens, 1348);
  assert.equal(entry.charged, 0.4312);
  assert.equal(entry.list_yuan, 0.004312);
  assert.equal(entry.estimated_yuan, 0.003665);
  assert.equal(entry.paid_yuan, null);
  assert.equal(entry.prices.length, 4);
  assert.equal((await creator('GET', '/billing/me')).gpt.available, 99.4658);
  const period = rows.period;
  await admin('PUT', '/admin/gpt/rate', { period, site: 'gz', pay_percent: 66 }, 400);
  await admin('PUT', '/admin/gpt/rate', { period, site: 'gz', pay_percent: 80 });
  assert.equal(getEdit(await list()).estimated_yuan, 0.00345);
  const confirm = (items, expected = 200) => admin('POST', '/admin/gpt/payments', { period, items }, expected);
  const actual = { call_id: entry.call_id, provider_request_id: entry.provider_request_id, paid_yuan: '0.018321' };
  await confirm([actual, { ...actual, call_id: 'absent' }], 400);
  assert.equal(getEdit(await list()).paid_yuan, null);
  await confirm([{ ...actual, provider_request_id: 'wrong' }], 400);
  assert.equal((await confirm([actual])).count, 1);
  assert.equal((await confirm([actual])).count, 0);
  await confirm([{ ...actual, paid_yuan: '0' }], 400);
  await confirm([{ ...actual, paid_yuan: '0', previous_yuan: '0.018321' }]);
  assert.equal(getEdit(await list()).paid_yuan, 0);
  assert.equal((await creator('GET', '/billing/me')).gpt.available, 99.4658);
  const totals = (await admin('GET', '/admin/gpt')).items.find(x => x.id === user.id);
  assert.equal(totals.used, 0.5342);
  assert.equal(totals.total_tokens, 1594);
  assert.equal(totals.confirmed, 1);
  assert.equal(totals.cost_yuan, 0.000824);
  const split = {
    ...data,
    input_tokens_details: {
      ...data.input_tokens_details,
      cached_tokens: 100,
      cached_tokens_details: { text_tokens: 10, image_tokens: 90 },
    },
  };
  responses.push(await picture('req-cached', split));
  const cached = await image('new-cache', { image_url: plain.local_path });
  assert.equal(cached.status, 'completed', cached.error_msg);
  const cacheRow = (await list()).items.find(x => x.provider_request_id === 'req-cached');
  assert.deepEqual(cacheRow.usage, { input_token: 85, input_image_token: 934, cache_token: 100, output_token: 229 });
  assert.equal(cacheRow.charged, 0.4082);
  await f.restart();
  assert.equal(getEdit(await list()).paid_yuan, 0);
  assert.equal((await creator('GET', '/billing/me')).gpt.available, 99.0576);
  responses.push(
    Response.json({ data: directory }),
    await picture('incomplete', { input_tokens: 1119, output_tokens: 229 })
  );
  const uncertain = await image('partial-usage', { image_url: plain.local_path });
  assert.equal(uncertain.status, 'completed', uncertain.error_msg);
  assert.ok((await creator('GET', '/billing/me')).gpt.frozen > 0);
  const pending = (await list()).items.find(x => x.provider_request_id === 'incomplete');
  assert.equal(pending.status, 'pending');
  assert.equal(pending.list_yuan, null);
  assert.equal(pending.total_tokens, null);
  assert.equal(pending.reported_usage.input_tokens, 1119);
  assert.equal((await admin('GET', '/admin/gpt')).items.find(x => x.id === user.id).cost_yuan, null);
});

test('GPT organization users pay independently, including GPT failures and review', async t => {
  const { f, admin, user, creator, calls, submit, enable, importAll, fund, responses, run } = await setup(t);
  await importAll();
  await enable(textModel);
  const tenant =
    require('../src/services/tenantService').tenantForUser(f.db, user.id) ||
    require('../src/services/tenantService').ensureDefaultTenant(f.db, f.admin.id);
  const group = f.db.prepare('SELECT id FROM tenants ORDER BY id LIMIT 1').get();
  const org = await admin(
    'POST',
    '/admin/customer-organizations',
    { config_tenant_id: tenant?.id || group.id, name: '企业共享测试' },
    201
  );
  const endpoint = '/admin/customer-organizations/' + org.id;
  await admin('PUT', endpoint + '/members', { members: [{ user_id: user.id, role: 'organization_admin' }] });
  await admin('POST', endpoint + '/balance-adjustments', {
    amount_credits: 1000,
    reason: '企业专用',
    idempotency_key: 'org-deposit',
  });
  const account = async () => creator('GET', '/billing/me');
  assert.equal((await account()).account_scope, 'organization');
  await submit('org-denied', 400);
  assert.equal(calls.filter(call => call.method === 'POST').length, 0);
  await fund(5);
  responses.push(stream('org-complete', [chunk, { usage }]), stream('org-unknown', [chunk]));
  assert.equal((await run('org-complete')).status, 'completed');
  assert.equal((await run('org-unknown')).status, 'completed');
  const before = await account();
  assert.equal(before.available, 1000);
  assert.equal(before.gpt.total_consumed, 0.132);
  assert.ok(before.gpt.frozen > 0);
  assert.equal((await creator('GET', '/billing/usage')).total, 0);
  assert.equal((await creator('GET', '/billing/gpt')).total, 2);
  const c = f.db.prepare("SELECT id FROM billing_reconciliation_cases WHERE provider_request_id='org-unknown'").get();
  const settle = '/admin/billing-reconciliations/' + c.id + '/settle';
  await creator('POST', settle, { usage: {} }, 403);
  await admin('POST', settle, { usage: { input_token: 1 } }, 400);
  const confirmed = { usage: { input_token: 800, cache_token: 200, output_token: 100 }, reason: '按账单核实' };
  await admin('POST', settle, confirmed);
  await admin('POST', settle, confirmed);
  const after = await account();
  assert.equal(after.available, 1000);
  assert.equal(after.gpt.frozen, 0);
  assert.equal(after.gpt.total_consumed, 0.264);
  const details = await admin('GET', '/admin/gpt/usage?keyword=org-unknown');
  assert.equal(details.items[0].manual_usage, true);
  assert.equal(details.items[0].reported_usage, null);
  assert.equal(details.items[0].total_tokens, 1100);
  assert.equal(details.items[0].list_yuan, 0.00132);
  assert.equal((await admin('GET', '/admin/gpt')).items.find(x => x.id === user.id).total_tokens, 2200);
});

test('GPT month rollover respects Shanghai and charges the original reservation once', async t => {
  const origin = new Date();
  const boundary = Date.UTC(origin.getUTCFullYear(), origin.getUTCMonth() + 1, 0, 16);
  t.mock.timers.enable({ apis: ['Date'], now: boundary - 10000 });
  const { creator, admin, user, enable, fund, importAll, submit, responses, finish, calls } = await setup(t);
  await importAll();
  await enable(textModel);
  await fund(5);
  const get = async () => (await creator('GET', '/billing/me')).gpt;
  const prior = await get();
  const pause = Promise.withResolvers();
  responses.push(pause.promise);
  const active = await submit('crossing-month');
  try {
    for (let i = 0; i < 120 && responses.length; i++) await delay(15);
    assert.equal(responses.length, 0);
    assert.ok((await get()).frozen > 4);
    await submit('no-double-hold', 400);
    await admin(
      'POST',
      '/admin/gpt/allowances',
      { user_ids: [user.id], period: prior.period, monthly_credits: 0, idempotency_key: 'held', reason: '测试' },
      400
    );
    t.mock.timers.tick(12000);
    const next = await get();
    assert.notEqual(prior.period, next.period);
    assert.equal(next.available, 5);
    assert.equal(next.frozen, 0);
  } finally {
    pause.resolve(stream('rollover', [chunk, { usage }]));
  }
  assert.equal((await finish('/tool-runs/' + active.id)).status, 'completed');
  assert.equal((await get()).available, 5);
  const old = await creator('GET', '/billing/gpt?period=' + prior.period);
  assert.equal(old.account.total_consumed, 0.132);
  assert.equal(old.account.frozen, 0);
  assert.equal(old.total, 1);
  assert.equal((await creator('GET', '/billing/gpt')).total, 0);
  assert.equal(calls.filter(call => call.method === 'POST').length, 1);
});

test('GPT monthly procurement thresholds are per site. Changing a tier never modifies spent credits', async t => {
  const { user, creator, admin, importAll, enable, fund, responses, image } = await setup(t);
  await importAll();
  // Fixture prices make one token worth exactly one CNY to exercise the thresholds.
  await enable(imageModel, { tokenImage: true, firstBook: true, rateOverride: 100000000 });
  await fund(8000000);
  for (const [tokens, yuan, rate] of [
    [29999, 29999, 85],
    [1, 30000, 80],
    [20000, 50000, 80],
    [1, 50001, 78],
  ]) {
    const key = 'threshold-' + yuan;
    responses.push(await picture(key, { input_tokens: 0, output_tokens: tokens, total_tokens: tokens }));
    const item = await image(key);
    assert.equal(item.status, 'completed', item.error_msg);
    const { items, rates } = await admin('GET', '/admin/gpt');
    assert.equal(rates.find(r => r.site === 'gz').pay_percent, rate);
    assert.equal(rates.find(r => r.site === 'us').pay_percent, 85);
    const member = items.find(person => person.id === user.id);
    assert.equal(member.list_yuan, yuan);
    assert.equal(member.cost_yuan, (yuan * rate) / 100);
    assert.equal(member.used, yuan * 100);
    assert.equal(member.total_tokens, yuan);
  }
  const period = (await admin('GET', '/admin/gpt')).period;
  await admin('PUT', '/admin/gpt/rate', { period, site: 'gz', pay_percent: 85 });
  const revised = await admin('GET', '/admin/gpt/usage');
  assert.ok(revised.items.every(r => r.pay_percent === 85));
  assert.equal(
    revised.items.reduce((sum, r) => sum + Math.round(r.charged * 10000), 0),
    50001 * 1000000
  );
  await admin('PUT', '/admin/gpt/rate', { period, site: 'gz', pay_percent: null });
  assert.equal((await admin('GET', '/admin/gpt/usage')).items[0].pay_percent, 78);
  assert.equal((await creator('GET', '/billing/me')).gpt.total_consumed, 5000100);
});

test('GPT statement uses per-call rounding, honors a paid zero and filters private usage by model', async t => {
  const { user, creator, admin, importAll, enable, fund, responses, image } = await setup(t);
  await importAll();
  await enable(imageModel, { tokenImage: true, firstBook: true });
  await fund(120);
  for (const key of ['rounding-1', 'rounding-2', 'rounding-3']) {
    responses.push(await picture(key, { input_tokens: 4, output_tokens: 1, total_tokens: 5 }));
    assert.equal((await image(key)).status, 'completed');
  }
  const { items, period } = await admin('GET', '/admin/gpt/usage');
  assert.equal(items.length, 3);
  const costs = async () => (await admin('GET', '/admin/gpt')).items.find(member => member.id === user.id);
  assert.equal((await costs()).cost_yuan, 0.000024);
  const entry = items[0];
  await admin('POST', '/admin/gpt/payments', {
    period,
    items: [{ call_id: entry.call_id, provider_request_id: entry.provider_request_id, paid_yuan: '0' }],
  });
  assert.equal((await costs()).cost_yuan, 0.000016);
  const self = await creator('GET', '/billing/gpt?model=' + textModel);
  assert.equal(self.total, 0);
  assert.deepEqual(self.models, [{ engine: imageModel, model: 'GPT Image 2' }]);
  assert.equal((await creator('GET', '/billing/gpt?model=' + imageModel + '&page_size=1&page=2')).items.length, 1);
  await admin('GET', '/admin/gpt/usage?user_id=abc', undefined, 400);
  await admin('GET', '/admin/gpt/usage?period=2026-99', undefined, 400);
});

test('Existing non-GPT project assets and personal uploads work in GPT edits, and saved edits stay available to the old model', async t => {
  const { f, user, creator, admin, login, importAll, enable, fund, drama, calls, responses, image, generate } =
    await setup(t);
  const bytes = await sharp({ create: { width: 96, height: 96, channels: 3, background: '#1b8768' } })
    .png()
    .toBuffer();
  const ordinary = [];
  const server = require('node:http').createServer(async (req, res) => {
    const chunks = [];
    for await (const part of req) chunks.push(part);
    ordinary.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ data: [{ b64_json: bytes.toString('base64') }] }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  f.db
    .prepare('UPDATE ai_service_configs SET base_url=? WHERE id=?')
    .run('http://127.0.0.1:' + server.address().port + '/v1', f.config.id);
  await admin('POST', '/admin/users/' + user.id + '/balance-adjustments', {
    amount_credits: 30,
    reason: '普通模型测试',
    idempotency_key: 'existing-balance',
  });
  const regular = async (id, source) => {
    const result = await image(id, {
      model: 'existing-image',
      size: '96x96',
      source_context: 'single_image_tool',
      image_url: source,
    });
    assert.equal(result.status, 'completed', result.error_msg);
    return result;
  };
  const old = await regular('before-gpt');
  const save = result => creator('POST', '/assets/import/image/' + result.id, {}, 201);
  const previous = await save(old);
  const library = async (scope = 'project', who = creator, search = '') =>
    (await who('GET', '/assets?type=image&scope=' + scope + (scope === 'project' ? '&drama_id=' + drama.id : '') + search))
      .items;
  async function upload(who, name) {
    const body = new FormData();
    body.append('file', new Blob([bytes], { type: 'image/png' }), name + '.png');
    body.append('name', name);
    return (await who('POST', '/media/upload', body, 201)).asset;
  }
  const personal = await upload(creator, 'personal-paper');
  const outsider = auth.createUser(f.db, { username: 'private-creator', password: 'fixture-password' }, f.admin.id);
  const stranger = await login(outsider.username);
  const privatePhoto = await upload(stranger, 'private-photo');
  const projectBefore = await library();
  assert.ok(projectBefore.some(a => a.id === previous.id));
  assert.ok((await library('global')).some(a => a.id === personal.id));
  assert.equal((await creator('GET', '/billing/me')).gpt, undefined);

  await importAll();
  await enable(imageModel, { firstBook: true, tokenImage: true });
  await fund(100);
  await f.restart();
  const members = await library();
  assert.deepEqual(
    members.map(a => [a.id, a.local_path]),
    projectBefore.map(a => [a.id, a.local_path])
  );
  assert.equal((await library('project', creator, '&keyword=' + encodeURIComponent(previous.name)))[0].id, previous.id);
  assert.equal((await library('global', creator, '&keyword=personal-paper'))[0].id, personal.id);
  assert.ok(!(await library('all')).some(a => a.id === privatePhoto.id));
  assert.ok(!(await library('all', stranger)).some(a => a.id === previous.id || a.id === personal.id));
  for (const model of [imageModel, 'existing-image']) {
    await generate(
      'private-' + model,
      { model, source_context: 'single_image_tool', image_url: privatePhoto.local_path },
      400
    );
    await generate(
      'mixed-' + model,
      { model, source_context: 'single_image_tool', reference_images: [previous.local_path, privatePhoto.local_path] },
      400
    );
  }
  assert.equal(ordinary.length, 1);
  assert.equal(calls.filter(c => c.method === 'POST').length, 0);
  responses.push(
    Response.json({ data: directory }),
    await picture('edit-other-model', {
      input_tokens: 102,
      input_tokens_details: { text_tokens: 2, image_tokens: 100 },
      output_tokens: 44,
      total_tokens: 146,
    })
  );
  const edit = await image('from-two-libraries', {
    source_context: 'single_image_tool',
    reference_images: [previous.local_path, personal.local_path],
  });
  assert.equal(edit.status, 'completed', edit.error_msg);
  const sent = calls.at(-1);
  assert.equal(sent.url, base + '/images/edits');
  const form = await new Response(sent.body, { headers: { 'Content-Type': sent.contentType } }).formData();
  const attachments = form.getAll('image[]');
  assert.equal(attachments.length, 2);
  const local = key => fs.readFileSync(path.join(f.root, 'storage', key));
  assert.deepEqual(Buffer.from(await attachments[0].arrayBuffer()), local(previous.local_path));
  assert.deepEqual(Buffer.from(await attachments[1].arrayBuffer()), local(personal.local_path));
  const edited = await save(edit);
  const normalBefore = await creator('GET', '/billing/me');
  assert.equal(normalBefore.available, 29);
  assert.equal(normalBefore.gpt.total_consumed, 0.0522);
  assert.ok((await library()).some(a => a.id === edited.id));
  await regular('back-to-old-model', edited.local_path);
  assert.equal(ordinary.length, 2);
  assert.ok(JSON.stringify(ordinary[1]).includes(local(edited.local_path).toString('base64')));
  const after = await creator('GET', '/billing/me');
  assert.equal(after.available, 28);
  assert.equal(after.gpt.available, normalBefore.gpt.available);
  await f.restart();
  const all = await library();
  for (const item of [previous, edited]) assert.ok(all.some(a => a.id === item.id && a.local_path === item.local_path));
  assert.equal(calls.filter(c => c.method === 'POST').length, 1);
});

async function stageTrial(t, members = 1, total = '2.5') {
  const ctx = await setup(t);
  const { f, user, connection, admin } = ctx;
  const patch = (input, expected = 200) => admin('PATCH', '/admin/provider-connections/' + connection.id, input, expected);
  await patch({ is_active: false });
  const memberIds = [user.id];
  if (members > 1) memberIds.push(f.admin.id);
  while (memberIds.length < members) {
    const person = auth.createUser(
      f.db,
      { username: 'trial-' + memberIds.length, password: 'fixture-password' },
      f.admin.id
    );
    memberIds.push(person.id);
  }
  for (const uid of memberIds)
    f.db
      .prepare('INSERT INTO operations_internal_members(user_id,added_by,added_at) VALUES(?,?,?)')
      .run(uid, f.admin.id, new Date().toISOString());
  const payload = {
    connection_id: connection.id,
    user_ids: memberIds,
    limit_yuan: total,
    reason: '隔离试用',
    idempotency_key: 'trial-limit',
  };
  const stage = (extra = {}, status = 200) => admin('POST', '/admin/gpt/trials', { ...payload, ...extra }, status);
  const view = async () => (await admin('GET', '/admin/provider-connections')).find(c => c.id === connection.id);
  const open = async () => patch({ is_active: true, confirm_trial_cap: true });
  return { ...ctx, patch, open, view, payload, stage, memberIds };
}

test('GPT trial stages 20 yuan for eight internal accounts exactly once and stays disabled until confirmed', async t => {
  const { stage, f, patch, creator, admin, memberIds, payload, view, calls, route } = await stageTrial(t, 8, '20');
  await creator('POST', '/admin/gpt/trials', payload, 403);
  const outsider = auth.createUser(f.db, { username: 'outside-trial', password: 'fixture-password' }, f.admin.id);
  await stage({ user_ids: [...memberIds, outsider.id] }, 400);
  assert.equal((await view()).trial, undefined);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM gpt_trial_members').get().n, 0);
  const plan = await stage();
  assert.equal(plan.reused, false);
  assert.equal(plan.credits_each, 250);
  assert.equal(plan.allocated_credits, 2000);
  assert.equal(plan.member_count, 8);
  assert.equal((await stage({ user_ids: [...memberIds].reverse() })).reused, true);
  await stage({ limit_yuan: '21' }, 400);
  await stage({ idempotency_key: 'another-plan' }, 400);
  await stage({ user_ids: [memberIds[0], memberIds[0]] }, 400);
  const member = (await creator('GET', '/billing/me')).gpt;
  assert.equal(member.trial.credits, 250);
  assert.equal(member.available, 0);
  assert.equal(member.trial.status, 'paused');
  assert.equal(member.monthly_credits, 0);
  assert.ok(!JSON.stringify(member).includes('credential_digest'));
  assert.ok(!JSON.stringify(member).includes('limit_yuan'));
  assert.equal((await admin('GET', '/admin/gpt')).items.filter(r => r.trials?.[0].credits === 250).length, 8);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM gpt_monthly_accounts').get().n, 0);
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM billing_audit_logs WHERE action='billing.gpt.trial.stage'").get().n, 1);
  await patch({ is_active: true }, 400);
  await patch({ api_key: 'replacement-for-a-paused-trial' }, 400);
  await patch({ base_url: 'https://api-us.linkcretech.com/v1', api_key: 'replacement' }, 400);
  await admin(
    'POST',
    '/admin/provider-connections',
    { name: '另建连接', provider: 'linkcredit', base_url: base, api_key: 'Bearer ' + key },
    400
  );
  await admin('POST', route + '/fetch', {}, 400);
  await f.restart();
  const restored = await view();
  assert.equal(restored.is_active, false);
  assert.equal(restored.trial.remaining_credits, 2000);
  assert.equal(restored.trial.confirmed, false);
  assert.equal(calls.length, 0);
});

test('GPT trial atomically holds once across month boundaries, stops at the ceiling and never spends monthly points', async t => {
  const day = new Date();
  const boundary = Date.UTC(day.getUTCFullYear(), day.getUTCMonth() + 1, 0, 16);
  t.mock.timers.enable({ apis: ['Date'], now: boundary - 10000 });
  const { f, stage, open, admin, view, creator, importAll, enable, responses, generate, calls, finish, fund, user, patch } =
    await stageTrial(t);
  await stage();
  await open();
  await importAll();
  await enable(imageModel, { firstBook: true, tokenImage: true, rateOverride: 10000 });
  const paid = () => calls.filter(c => c.method === 'POST').length;
  const current = async () => (await creator('GET', '/billing/me')).gpt;
  const before = await current();
  assert.equal(before.available, 250);
  const active = Promise.withResolvers();
  responses.push(active.promise);
  const started = await generate('trial-one');
  try {
    for (let i = 0; responses.length && i < 160; i++) await delay(20);
    assert.equal(paid(), 1);
    assert.equal((await current()).frozen, 30.72);
    await generate('trial-two', {}, 400);
    t.mock.timers.tick(12000);
    const next = await current();
    assert.notEqual(next.period, before.period);
    assert.equal(next.frozen, 30.72);
    assert.equal(next.available, 219.28);
  } finally {
    active.resolve(await picture('trial-image', { input_tokens: 10000, output_tokens: 15000, total_tokens: 25000 }));
  }
  const done = await finish('/images/' + started.id);
  assert.equal(done.status, 'completed', done.error_msg);
  const exhausted = await view();
  assert.equal(exhausted.is_active, false);
  assert.equal(exhausted.trial.stopped, true);
  assert.equal(exhausted.trial.remaining_credits, 0);
  assert.equal((await current()).trial.used, 250);
  assert.equal((await current()).trial.available, 0);
  await patch({ is_active: true, confirm_trial_cap: true }, 400);
  await fund(200);
  await generate('trial-three', {}, 400);
  assert.equal((await current()).available, 200);
  await f.restart();
  assert.equal((await view()).trial.stopped, true);
  assert.equal((await current()).trials[0].used, 250);
  assert.equal((await current()).available, 200);
  assert.equal(paid(), 1);
  assert.equal((await admin('GET', '/admin/gpt/usage?period=' + before.period + '&user_id=' + user.id)).items.length, 1);
});

test('GPT trial rejects outsiders, releases explicit rejection and pauses new attempts after uncertain delivery', async t => {
  const { f, stage, open, user, admin, view, creator, importAll, enable, responses, generate, calls, image, patch } =
    await stageTrial(t);
  await stage();
  await open();
  await importAll();
  await enable(imageModel, { firstBook: true, tokenImage: true });
  const current = async () => (await creator('GET', '/billing/me')).gpt;
  // Even a valid monthly allowance cannot authorize access to another member’s trial.
  await admin('POST', '/admin/gpt/allowances', {
    user_ids: [f.admin.id],
    monthly_credits: 500,
    idempotency_key: 'ordinary-month',
    reason: '隔离月度积分',
  });
  const project = await admin('POST', '/dramas', { title: '独立项目' }, 201);
  await admin(
    'POST',
    '/images',
    { model: imageModel, idempotency_key: 'outside', prompt: '测试', drama_id: project.id, size: '64x64' },
    400
  );
  assert.equal(calls.filter(c => c.method === 'POST').length, 0);
  responses.push(Response.json({ error: { code: 'forbidden' } }, { status: 403 }));
  assert.equal((await image('trial-rejected')).status, 'failed');
  assert.equal((await current()).available, 250);
  assert.equal((await view()).trial.remaining_credits, 250);
  responses.push(new Response(null, { status: 503 }));
  assert.equal((await image('trial-uncertain')).status, 'failed');
  assert.ok((await current()).frozen > 0);
  assert.equal((await view()).trial.pending, 1);
  await f.restart();
  await generate('trial-next', {}, 400);
  const statement = await admin('GET', '/admin/gpt/usage?user_id=' + user.id);
  const held = statement.items.find(row => row.status === 'pending');
  assert.ok(held?.call_id);
  await admin('POST', '/admin/gpt/payments', {
    period: statement.period,
    items: [{ call_id: held.call_id, provider_request_id: held.provider_request_id, paid_yuan: '2.5' }],
  });
  assert.equal((await view()).trial.stopped, true);
  assert.equal((await current()).total_consumed, 0);
  await patch({ is_active: true, confirm_trial_cap: true }, 400);
  assert.equal(calls.filter(c => c.method === 'POST').length, 2);
});

test('GPT trial shares stay independent across text and image submissions. One-time spending is pooled without borrowing or resetting', async t => {
  const {
    f,
    user,
    stage,
    open,
    patch,
    admin,
    creator,
    connection,
    importAll,
    view,
    enable,
    responses,
    image,
    generate,
    calls,
  } = await stageTrial(t, 2, '5');
  await stage();
  await open();
  await importAll();
  await enable(imageModel, { tokenImage: true, firstBook: true, rateOverride: 10000 });
  await enable(textModel, { rateOverride: 10000 });
  const project = await admin('POST', '/dramas', { title: '试用项目' }, 201);
  responses.push(await picture('trial-a', { input_tokens: 100, output_tokens: 24900, total_tokens: 25000 }));
  const saved = await image('take-my-share');
  assert.equal(saved.status, 'completed', saved.error_msg);
  const mid = await view();
  assert.equal(mid.trial.remaining_credits, 250);
  assert.equal(mid.is_active, true);
  assert.equal((await creator('GET', '/billing/me')).gpt.available, 0);
  assert.equal((await admin('GET', '/billing/me')).gpt.available, 250);
  await generate('take-second-share', {}, 400);
  await patch({ is_active: false });
  assert.equal((await admin('GET', '/billing/me')).gpt.available, 0);
  await patch({ is_active: true }, 400);
  await open();
  assert.equal((await admin('GET', '/billing/me')).gpt.available, 250);
  responses.push(
    stream('trial-b', [chunk, { usage: { prompt_tokens: 2000, completion_tokens: 23000, total_tokens: 25000 } }])
  );
  const started = await admin(
    'POST',
    '/tools/script_analysis/runs',
    { drama_id: project.id, model: textModel, idempotency_key: 'last-share', input: { script: '纸船的一天' } },
    201
  );
  let result;
  for (let i = 0; i < 150; i++) {
    result = await admin('GET', '/tool-runs/' + started.id);
    if (['completed', 'failed'].includes(result.status)) break;
    await delay(30);
  }
  assert.equal(result.status, 'completed', result.error_msg);
  assert.ok((await view()).trial.stopped);
  assert.equal((await view()).is_active, false);
  assert.equal(calls.filter(r => r.method === 'POST').length, 2);
  const rows = f.db
    .prepare('SELECT user_id,total_consumed_micro,balance_micro,frozen_micro FROM gpt_trial_members WHERE connection_id=?')
    .all(connection.id);
  assert.deepEqual(rows.map(r => r.user_id).sort(), [f.admin.id, user.id].sort());
  assert.ok(rows.every(r => r.total_consumed_micro === 2500000 && !r.balance_micro && !r.frozen_micro));
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM billing_audit_logs WHERE action='billing.gpt.trial.stop'").get().n, 1);
});

test('GPT trial rechecks internal attribution after staging and accounts for over-budget evidence without retry', async t => {
  const { f, stage, open, view, creator, importAll, enable, responses, generate, image, user, calls } = await stageTrial(t);
  await stage();
  await open();
  await importAll();
  await enable(imageModel, { tokenImage: true, firstBook: true, rateOverride: 10000 });
  const cancel = f.db.prepare('DELETE FROM operations_internal_members WHERE user_id=?');
  cancel.run(user.id);
  assert.equal((await creator('GET', '/billing/me')).gpt.available, 0);
  assert.equal((await creator('GET', '/billing/me')).gpt.trial.status, 'paused');
  await generate('no-longer-internal', {}, 400);
  assert.equal(calls.filter(c => c.method === 'POST').length, 0);
  f.db
    .prepare('INSERT INTO operations_internal_members(user_id,added_by,added_at) VALUES(?,?,?)')
    .run(user.id, f.admin.id, new Date().toISOString());
  assert.equal((await creator('GET', '/billing/me')).gpt.available, 250);
  responses.push(await picture('over-usage', { input_tokens: 100, output_tokens: 25000, total_tokens: 25100 }));
  await image('provider-overage');
  const info = await view();
  assert.equal(info.is_active, false);
  assert.equal(info.trial.remaining_credits, 0);
  const balance = (await creator('GET', '/billing/me')).gpt;
  assert.equal(balance.available, 0);
  assert.equal(balance.total_consumed, 0);
  assert.ok(balance.frozen > 0);
  await f.restart();
  assert.equal((await view()).trial.stopped, true);
  assert.equal(calls.filter(c => c.method === 'POST').length, 1);
});

test('GPT trial allows explicit platform-only limits and records the missing supplier cap', async t => {
  const { stage, patch, view, f, calls } = await stageTrial(t);
  await stage();
  await patch({ is_active: true, trial_limit_mode: 'platform_only' }, 400);
  await patch({ is_active: true, trial_limit_mode: 'platform_only', accept_supplier_overage: true });
  await f.restart();
  assert.equal((await view()).is_active, true);
  const audit = f.db.prepare("SELECT detail_json FROM billing_audit_logs WHERE action='billing.gpt.trial.platform_limit'").get();
  assert.equal(JSON.parse(audit.detail_json).supplier_cap_confirmed, false);
  await patch({ is_active: false });
  await patch({ is_active: true }, 400);
  assert.equal(calls.length, 0);
});
