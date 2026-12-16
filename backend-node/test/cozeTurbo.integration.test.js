'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { modelCatalogFixture } = require('./helpers/modelCatalogFixture');
const ai = require('../src/services/aiConfigService');
const auth = require('../src/services/authService');
const billing = require('../src/services/billingService');
const prices = require('../src/services/providerPriceService');
const costRates = require('../src/services/supplierCostRates');
const tenants = require('../src/services/tenantService');

const family = 'coze-2-2-turbo';
const model = 'coze-2-2-turbo-261215';
const displayName = 'Coze-2.2-Turbo';
const charge = (Type, Price) => ({ Type, Price, UnitCode: '千tokens' });
const charges = [
  charge('BatchInferencePrompt', 0.0015), charge('AudioPrompt', 0.045),
  charge('InferencePrompt', 0.003), charge('InferenceCompletion', 0.015),
  charge('ContextSessionHit', 0.00015), charge('BatchInferenceCacheHit', 0.00015),
];
const activation = { FoundationModelName: family, DisplayName: displayName, State: 'Available',
  MultiChargeItems: [{ MaxPromptTokens: 1048576, ChargeItems: charges }] };

async function fixture(t, activations = [activation]) {
  const f = await modelCatalogFixture();
  t.after(() => f.close());
  const requests = [];
  const responses = [];
  const supplier = http.createServer(async (req, res) => {
    if (req.method === 'GET' && req.url === '/api/v3/models') {
      res.setHeader('content-type', 'application/json');
      const data = activations.flatMap(({ FoundationModelName: name }) => [
        { id: name + '-261215', name, version: '261215' }, { id: name },
      ]);
      return res.end(JSON.stringify({ data }));
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    requests.push({ url: req.url, method: req.method, body, bearer: req.headers.authorization === 'Bearer fixture-only' });
    const reply = responses.shift();
    if (!reply || reply.status) { res.writeHead(reply?.status || 400); return res.end('{}'); }
    if (reply.wait) await reply.wait;
    if (!body.stream) {
      res.setHeader('content-type', 'application/json');
      return res.end(JSON.stringify({ id: reply.id, choices: [{ message: { content: reply.text, reasoning_content: 'internal-only' } }], usage: reply.usage }));
    }
    res.setHeader('content-type', 'text/event-stream');
    const event = (delta, finish_reason, usage) => 'data: ' + JSON.stringify({ id: reply.id, choices: [{ delta, finish_reason }], usage }) + '\r\n\r\n';
    res.write(event({ reasoning_content: 'internal-only' }, null));
    // Ark 2.2 returns usage in the finish chunk. Split a Chinese code point across writes.
    const data = Buffer.from(event({ content: reply.text }, 'stop', reply.usage));
    const split = data.findIndex(byte => byte >= 0xe0) + 1;
    res.write(data.subarray(0, split));
    await delay(10);
    res.end(Buffer.concat([data.subarray(split), Buffer.from('data: [DONE]\r\n\r\n')]));
  });
  supplier.listen(0, '127.0.0.1');
  await once(supplier, 'listening');
  t.after(() => new Promise(resolve => supplier.close(resolve)));
  const base = 'http://127.0.0.1:' + supplier.address().port + '/api/v3';
  const queries = [];
  const original = global.fetch;
  t.mock.method(global, 'fetch', async (url, init) => {
    const target = new URL(url);
    if (target.hostname === '127.0.0.1') return original(url, init);
    assert.equal(target.hostname, 'open.volcengineapi.com');
    const action = target.searchParams.get('Action');
    const body = JSON.parse(init.body);
    queries.push({ action, body });
    const items = action === 'ListFoundationModelVersions' ? [
      { FoundationModelName: family, ModelVersion: '261215', Status: 'Published' },
      { FoundationModelName: family, ModelVersion: 'latest' },
      { FoundationModelName: 'doubao-seed-2-2-turbo', ModelVersion: '261215' },
    ] : activations;
    const Result = action === 'ListBillDetail' ? { List: [], Total: 0 } : { Items: items, TotalCount: items.length };
    return new Response(JSON.stringify({ ResponseMetadata: { RequestId: 'mock-' + action }, Result }));
  });
  async function login(username) {
    const result = await f.request('POST', '/auth/login', { username, password: 'fixture-password' });
    assert.equal(result.status, 200);
    return async (method, path, body, expected = 200) => {
      const r = await f.request(method, path, body, result.cookie);
      assert.equal(r.status, expected, path + ' ' + JSON.stringify(r.body).slice(0, 400));
      return r.body.data;
    };
  }
  const admin = await login(f.admin.username);
  const provider = await admin('POST', '/admin/provider-connections', { name: 'Coze fixture', provider: 'volcengine', base_url: base, api_key: 'fixture-only' });
  const route = '/admin/model-discovery/provider-' + provider.id;
  const user = auth.createUser(f.db, { username: 'coze-creator', password: 'fixture-password' }, f.admin.id);
  const creator = await login(user.username);
  const drama = await creator('POST', '/dramas', { title: '隔离测试项目' }, 201);
  const submit = (key, status = 201, type = 'script_writing', extra = {}) => creator('POST', '/tools/' + type + '/runs', {
    drama_id: drama.id, model, idempotency_key: key, input: { premise: '春天的第一场雨', script: '雨落在窗边。' }, ...extra,
  }, status);
  const finish = async run => {
    for (let i = 0; i < 100; i++) {
      const current = await creator('GET', '/tool-runs/' + run.id);
      if (['completed', 'failed'].includes(current.status)) return current;
      await delay(30);
    }
    assert.fail('tool run did not finish');
  };
  return { f, requests, responses, queries, admin, creator, user, route, submit, finish, drama, base };
}

test('Coze 2.2 Turbo discovery, price approval, exact model selection and billed generation through HTTP survive restart', async t => {
  const { f, requests, responses, queries, admin, creator, user, route, submit, finish } = await fixture(t);
  const old = 'doubao-seed-2-1-turbo-260628';
  await admin('POST', route + '/import', { models: [old] });
  const config = ai.listConfigs(f.db, 'text')[0];
  const book = billing.savePriceBook(f.db, f.admin.id, { name: '历史文本价目', status: 'published', provider: 'volcengine',
    items: [{ service_type: 'text', model: old, meter: 'request', unit_price: 1 }] });
  f.db.prepare('UPDATE billing_price_books SET system_managed=1,version=101 WHERE id=?').run(book.id);
  const history = f.db.prepare('SELECT * FROM billing_price_book_items WHERE price_book_id=?').all(book.id);
  const credential = ai.createConfig(f.db, f.log, { service_type: 'model_ark_asset', provider: 'volcengine', name: '本地模拟',
    model: 'asset', settings: JSON.stringify({ access_key_id: 'fixture-ak', secret_access_key: 'fixture-sk' }) });
  const fetchModels = (source, body = {}) => admin('POST', route + '/fetch', { source, credential_config_id: credential.id, ...body });
  await creator('POST', route + '/fetch', { source: 'openai' }, 403);
  const base = (await fetchModels('volcengine_activations')).models[0];
  assert.equal(base.importable, false);
  assert.equal(base.foundation_model, family);
  assert.equal(base.capability, 'text');
  await admin('POST', route + '/import', { models: [family], source: 'volcengine_activations' }, 400);
  await admin('POST', route + '/import', { models: [displayName] }, 400);
  await admin('POST', route + '/import', { models: [displayName + '-261215'] }, 400);
  await admin('POST', '/admin/model-catalog', { service_type: 'text', model: family, config_id: config.id }, 400);
  const versions = await fetchModels('volcengine_versions', { foundation_model: family });
  assert.equal(queries[1].action, 'ListFoundationModelVersions');
  assert.equal(queries[1].body.FoundationModelName, family);
  assert.deepEqual(versions.models.map(row => row.id), [model]);
  assert.equal(versions.ignored, 2);
  assert.deepEqual((await fetchModels('volcengine_versions', { foundation_model: displayName })).models, versions.models);
  const keyed = await fetchModels('openai');
  assert.deepEqual(keyed.models.map(row => row.id), [model]);
  assert.equal(keyed.ignored, 1);
  for (const row of [keyed.models[0], versions.models[0]]) {
    assert.equal(row.id, model);
    assert.equal(row.display_name, displayName);
    assert.equal(row.capability, 'text');
  }
  const input = { source: 'volcengine_versions', models: [model], display_names: { [model]: displayName } };
  await admin('POST', route + '/import', { ...input, capabilities: { [model]: 'video' } }, 400);
  assert.deepEqual((await admin('POST', route + '/import', input)).added, [model]);
  assert.equal((await admin('POST', route + '/import', input)).skipped, 1);
  await admin('POST', '/ai-configs/test', { config_id: config.id, model: family }, 400);
  await admin('POST', '/ai-configs/test', { provider: 'volcengine', model, base_url: config.base_url, api_key: 'fixture-only' }, 400);
  await admin('POST', '/ai-configs/test', { config_id: config.id, model });
  const row = { model, display_name: displayName, service_type: 'text', status: 'active' };
  await admin('POST', '/admin/model-catalog', row, 400);
  const visible = async () => (await creator('GET', '/models/available')).some(item => item.model === model);
  assert.equal(await visible(), false);
  await submit('unpriced', 400);
  const probe = await admin('POST', '/admin/provider-prices/volcengine/probe', {});
  assert.equal(probe.ark_status, 'success');
  assert.equal(probe.billing_status, 'success');
  const sync = await admin('POST', '/admin/provider-prices/volcengine/sync', {});
  const path = '/admin/provider-price-syncs/' + sync.id;
  const candidates = sync.candidates.filter(c => c.provider_model === family);
  assert.deepEqual(Object.fromEntries(candidates.map(c => [c.meter, c.new_unit_price_micro])),
    { input_token: 3000000, cache_token: 150000, output_token: 15000000 });
  assert.ok(candidates.every(c => c.service_type === 'text' && c.billing_key === model && c.unit_size === 1000000 && c.review_status === 'pending'));
  for (const c of sync.candidates) {
    await admin('PATCH', path + '/candidates/' + c.id, { review_status: c.provider_model === family ? 'accepted' : 'rejected' });
  }
  const draft = await admin('POST', path + '/create-draft', {}, 201);
  await admin('POST', '/admin/price-books/' + draft.id + '/publish',
    { confirm: true, notify_users: false, idempotency_key: 'coze-fixture', reason: '隔离验收' });
  assert.equal(await visible(), false);
  await submit('not-active', 400);
  await admin('POST', '/admin/model-catalog', row);
  assert.equal(await visible(), true);
  const configs = await creator('GET', '/ai-configs?service_type=text&selectable=true');
  assert.equal(configs.find(c => c.id === config.id).display_names[model], displayName);
  const adminChoices = await admin('GET', '/ai-configs?service_type=text&selectable=true');
  assert.equal(adminChoices.find(c => c.id === config.id).display_names[model], displayName);
  assert.ok(!JSON.stringify(configs).includes('fixture-only'));
  await submit('insufficient', 400);
  assert.equal(requests.length, 0);
  billing.adjustBalance(f.db, f.admin.id, user.id, 100, 'fixture balance');
  const usage = { prompt_tokens: 1000, prompt_tokens_details: { cached_tokens: 200 }, completion_tokens: 120, completion_tokens_details: { reasoning_tokens: 20 } };
  const content = JSON.stringify([{ episode: 1, title: '相遇', content: '春雨落在窗边。' }]);
  let release;
  const wait = new Promise(resolve => { release = resolve; });
  responses.push({ id: 'coze-writing', text: content, usage, wait });
  const start = await submit('coze-writing');
  try {
    assert.equal((await submit('coze-writing')).id, start.id);
    await creator('POST', '/tool-runs/' + start.id + '/retry', {}, 400);
  } finally { release(); }
  const run = await finish(start);
  assert.equal(run.status, 'completed', run.error_msg);
  assert.equal(run.output.episodes[0].content, '春雨落在窗边。');
  assert.equal(requests.length, 1);
  const sent = requests[0];
  assert.equal(sent.url, '/api/v3/chat/completions');
  assert.equal(sent.method, 'POST');
  assert.ok(sent.bearer);
  assert.equal(sent.body.model, model);
  assert.equal(sent.body.stream, true);
  assert.equal(sent.body.max_tokens, 2200);
  assert.equal(billing.getAuthorization(f.db, run.billing_authorization_id).snapshot.usage.output_token, sent.body.max_tokens);
  assert.equal(sent.body.stream_options, undefined);
  assert.equal(sent.body.temperature, undefined);
  assert.deepEqual(sent.body.thinking, { type: 'disabled' });
  const ledger = () => f.db.prepare('SELECT * FROM billing_usage_logs WHERE authorization_id=?').get(run.billing_authorization_id);
  assert.ok(ledger(), 'token-only billing must settle without an extra request meter');
  assert.equal(ledger().provider_request_id, 'coze-writing');
  assert.equal(ledger().charged_micro, 4230);
  assert.deepEqual(JSON.parse(ledger().usage_json), { input_token: 800, cache_token: 200, output_token: 120 });
  const costs = f.db.prepare(`SELECT c.model,c.provider_request_id,r.usage_json FROM cost_calls c
    JOIN cost_revisions r ON c.latest_revision_id=r.id WHERE c.authorization_id=?`).all(run.billing_authorization_id);
  assert.equal(costs.length, 1);
  assert.equal(costs[0].model, model);
  assert.equal(costs[0].provider_request_id, 'coze-writing');
  assert.equal(JSON.parse(costs[0].usage_json).cache_token, 200);
  assert.equal((await submit('coze-writing')).id, run.id);
  await submit('coze-writing', 400, 'script_analysis');
  responses.push({ id: 'coze-analysis', text: '{"overview":"大雨"}', usage: { prompt_tokens: 20, completion_tokens: 10 } });
  const analysis = await finish(await submit('coze-analysis', 201, 'script_analysis'));
  assert.equal(analysis.streamed_text, '{"overview":"大雨"}');
  assert.equal(requests[1].body.stream_options, undefined);
  assert.equal(requests[1].body.model, model);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM billing_usage_logs WHERE model=?').get(model).n, 2);
  responses.push({ id: 'coze-missing', text: content });
  const missing = await finish(await submit('coze-missing'));
  const pending = () => f.db.prepare('SELECT status FROM billing_reconciliation_cases WHERE authorization_id=?').get(missing.billing_authorization_id);
  assert.equal(pending().status, 'pending');
  responses.push({ status: 400 });
  const failed = await finish(await submit('coze-refusal'));
  assert.equal(failed.status, 'failed');
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM billing_transactions WHERE authorization_id=? AND type='void'").get(failed.billing_authorization_id).n, 1);
  responses.push({ id: 'coze-retry', text: content, usage });
  const retried = await finish(await creator('POST', '/tool-runs/' + failed.id + '/retry', {}));
  assert.equal(retried.id, failed.id);
  assert.equal(retried.status, 'completed');
  assert.equal(retried.continuation_count, 1);
  assert.notEqual(retried.billing_authorization_id, failed.billing_authorization_id);
  assert.equal(f.db.prepare('SELECT provider_request_id FROM billing_usage_logs WHERE authorization_id=?').get(retried.billing_authorization_id).provider_request_id, 'coze-retry');
  const settled = ledger();
  await f.restart();
  assert.equal((await creator('GET', '/tool-runs/' + run.id)).model, model);
  assert.equal((await creator('GET', '/tool-runs')).find(r => r.id === run.id).status, 'completed');
  assert.equal(await visible(), true);
  assert.deepEqual(ledger(), settled);
  assert.equal(pending().status, 'pending');
  assert.equal((await submit('coze-writing')).id, run.id);
  assert.equal((await admin('GET', path)).candidates.length, sync.candidates.length);
  assert.deepEqual(f.db.prepare('SELECT * FROM billing_price_book_items WHERE price_book_id=?').all(book.id), history);
  const after = ai.getConfig(f.db, config.id);
  assert.deepEqual(after.model, [old, model]);
  assert.equal(after.default_model, config.default_model);
  assert.equal(requests.length, 5);
});

test('manual Coze import uses the catalog label and project story generation preserves the dated model, usage and episodes', async t => {
  const { f, admin, creator, user, route, requests, responses, drama } = await fixture(t);
  await admin('POST', route + '/import', { models: [model] });
  const rows = await admin('GET', '/admin/model-catalog');
  const entry = rows.find(r => r.model === model);
  assert.equal(entry.display_name, displayName);
  assert.equal(entry.status, 'draft');
  assert.deepEqual(entry.price_template, { provider: 'volcengine', meters: ['input_token', 'cache_token', 'output_token'], unit_size: 1000000 });
  assert.equal(rows.find(r => r.model === 'existing-image').price_template, undefined);
  const other = billing.savePriceBook(f.db, f.admin.id, { name: '其他渠道', status: 'published', provider: 'richbest',
    items: [{ service_type: 'text', model, meter: 'request', unit_price: 1 }] });
  await admin('POST', '/admin/model-catalog', { service_type: 'text', model, status: 'active' }, 400);
  const draftData = { service_type: 'text', model, price_book_id: f.book.id,
    items: entry.price_template.meters.map((meter, i) => ({
      meter, unit_price: [300, 15, 1500][i], conditions_json: { unit_size: entry.price_template.unit_size },
    })) };
  const draftPath = '/admin/model-catalog/price-draft';
  await admin('POST', draftPath, { ...draftData, price_book_id: other.id }, 400);
  const draft = await admin('POST', draftPath, draftData, 201);
  assert.equal(draft.items.filter(item => item.model === model && item.conditions_json.unit_size === 1000000).length, 3);
  await admin('POST', '/admin/price-books/' + draft.id + '/publish',
    { confirm: true, notify_users: false, idempotency_key: 'coze-manual', reason: '模拟手动定价' });
  billing.adjustBalance(f.db, f.admin.id, user.id, 100, 'fixture');
  await admin('POST', '/admin/model-catalog', { service_type: 'text', model, display_name: displayName, status: 'active' });
  const input = { model, drama_id: drama.id, premise: '海岸与灯塔', idempotency_key: 'project-coze-story' };
  responses.push({ id: 'coze-project', text: '[{"episode":1,"title":"重逢","content":"灯塔亮了。"}]',
    usage: { prompt_tokens: 1000, prompt_tokens_details: { cached_tokens: 200 }, completion_tokens: 120 } });
  const task = await creator('POST', '/generation/story', input);
  assert.equal(task.status, 'pending');
  const taskPath = '/tasks/' + task.task_id;
  let result;
  for (let i = 0; i < 120; i++) {
    result = await creator('GET', taskPath);
    if (['completed', 'failed'].includes(result.status)) break;
    await delay(30);
  }
  assert.equal(result.status, 'completed', result.error || result.message);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].body.model, model);
  assert.deepEqual(requests[0].body.thinking, { type: 'disabled' });
  const usagePath = '/billing/usage?drama_id=' + drama.id;
  const usage = (await creator('GET', usagePath)).items;
  assert.equal(usage.length, 1);
  assert.equal(usage[0].charged_micro, 4230);
  assert.equal(usage[0].provider_request_id, 'coze-project');
  assert.equal(usage[0].snapshot.provider_model, model);
  assert.equal(usage[0].source_kind, 'story_generation');
  await f.restart();
  assert.equal((await creator('GET', taskPath)).status, 'completed');
  assert.equal((await creator('GET', '/dramas/' + drama.id)).episodes[0].script_content, '灯塔亮了。');
  assert.deepEqual((await creator('GET', usagePath)).items.map(r => r.id), [usage[0].id]);
  assert.equal(requests.length, 1);
});

test('Coze vision uses the selected text connection, with the real model still subject to catalog checks under a billing alias', async t => {
  const { f, admin, creator, user, requests, responses, submit, finish, drama, base } = await fixture(t);
  const key = 'ark-writing-contract';
  const config = { provider: 'volcengine', base_url: base, api_key: 'fixture-only', service_type: 'text',
    name: '定制文本计费', billing_key: key, catalog_managed: true };
  await admin('POST', '/ai-configs', { ...config, model: [family] }, 400);
  await admin('POST', '/ai-configs', { ...config, model: [model] }, 201);
  // An unrelated default must never receive this project's image.
  ai.createConfig(f.db, f.log, { name: '其他默认文本', provider: 'fixture', base_url: base,
    api_key: 'different', service_type: 'text', model: ['unrelated-model'], is_default: true, priority: 999 });
  assert.equal(ai.listConfigs(f.db, 'text')[0].model[0], 'unrelated-model');
  billing.savePriceBook(f.db, f.admin.id, { name: '测试自定义键', status: 'published', provider: 'volcengine',
    items: ['input_token', 'cache_token', 'output_token'].map((meter, i) => ({
      service_type: 'text', model: key, meter, unit_price: [300, 15, 1500][i], conditions_json: { unit_size: 1000000 },
    })) });
  billing.adjustBalance(f.db, f.admin.id, user.id, 100, 'fixture');
  await submit('not-yet-active', 400);
  assert.equal(requests.length, 0);
  await admin('POST', '/admin/model-catalog', { service_type: 'text', model, display_name: displayName, status: 'active' });
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
  fs.mkdirSync(path.join(f.root, 'storage'), { recursive: true });
  fs.writeFileSync(path.join(f.root, 'storage', 'fixture.png'), png);
  const at = new Date().toISOString();
  const asset = f.db.prepare(`INSERT INTO assets (drama_id, name, type, url, local_path, file_size, mime_type, created_at, updated_at)
    VALUES (?, '本地素材', 'image', '', 'fixture.png', ?, 'image/png', ?, ?)`).run(drama.id, png.length, at, at);
  const args = { assets: [{ asset_id: Number(asset.lastInsertRowid) }], input: { language: 'zh' } };
  await submit('missing-asset', 400, 'reverse_prompt');
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM billing_transactions WHERE idempotency_key='missing-asset'").get().n, 0);
  responses.push({ id: 'coze-vision', text: '窗边的雨滴。', usage: { prompt_tokens: 1000, completion_tokens: 100 } });
  const run = await finish(await submit('vision', 201, 'reverse_prompt', args));
  assert.equal(run.status, 'completed', run.error_msg);
  assert.equal(run.output.prompt, '窗边的雨滴。');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].body.model, model);
  assert.ok(requests[0].bearer);
  assert.equal(requests[0].body.temperature, undefined);
  assert.deepEqual(requests[0].body.thinking, { type: 'disabled' });
  assert.equal(requests[0].body.messages.at(-1).content[1].image_url.url, 'data:image/png;base64,' + png.toString('base64'));
  const usage = (await creator('GET', '/billing/usage')).items;
  assert.equal(usage.length, 1);
  assert.equal(usage[0].model, key);
  assert.equal(usage[0].snapshot.provider_model, model);
  assert.equal(usage[0].provider_request_id, 'coze-vision');
  assert.equal(usage[0].charged_micro, 4500);
  responses.push({ id: 'coze-no-content', text: '' });
  const noContent = await finish(await submit('vision-empty', 201, 'reverse_prompt', args));
  assert.equal(noContent.status, 'failed');
  assert.ok(!JSON.stringify(noContent).includes('internal-only'));
});

test('Coze checks the project group connection and its own price book before dispatching a saved ID', async t => {
  const { f, admin, creator, user, requests, responses, submit, finish, route } = await fixture(t);
  await admin('POST', route + '/import', { models: [model] });
  const config = ai.listConfigs(f.db, 'text')[0];
  const items = ['input_token', 'cache_token', 'output_token'].map((meter, i) => ({
    service_type: 'text', model, meter, unit_price: [300, 15, 1500][i], conditions_json: { unit_size: 1000000 },
  }));
  const complete = billing.savePriceBook(f.db, f.admin.id, { name: '平台定价', status: 'published', provider: 'volcengine', items });
  const partial = billing.savePriceBook(f.db, f.admin.id, { name: '仅输入', status: 'published', provider: 'volcengine',
    items: [{ ...items[0], model: 'group-placeholder' }] });
  f.db.prepare('UPDATE billing_price_books SET owner_user_id=? WHERE id=?').run(f.admin.id, partial.id);
  f.db.prepare('UPDATE billing_price_book_items SET model=? WHERE price_book_id=?').run(model, partial.id);
  await admin('POST', '/admin/model-catalog', { service_type: 'text', model, display_name: displayName, status: 'active' });
  const group = tenants.writeTenant(f.db, f.admin.id, { name: '编剧组' });
  tenants.setMember(f.db, group.id, user.id);
  billing.adjustBalance(f.db, f.admin.id, user.id, 100, 'fixture');
  const visible = async () => (await creator('GET', '/ai-configs?service_type=text&selectable=true')).some(c => c.model.includes(model));
  // Automatically copied group templates contain the model ID but no key.
  assert.equal(await visible(), false);
  await submit('group-template-without-key', 400);
  tenants.replaceBindings(f.db, group.id, { ai_config_ids: [], price_book_id: complete.id });
  assert.equal(await visible(), false);
  await submit('group-unbound', 400);
  const other = tenants.writeTenant(f.db, f.admin.id, { name: '其他项目组' });
  tenants.replaceBindings(f.db, other.id, { ai_config_ids: [config.id], price_book_id: complete.id });
  await creator('POST', '/generation/story', { model, premise: '雨停了', tenant_id: other.id, idempotency_key: 'group-mismatch' }, 400);
  tenants.replaceBindings(f.db, group.id, { ai_config_ids: [config.id], price_book_id: partial.id });
  assert.equal(await visible(), false);
  await submit('group-partial', 400);
  assert.equal(requests.length, 0);
  tenants.replaceBindings(f.db, group.id, { ai_config_ids: [config.id], price_book_id: complete.id });
  assert.equal(await visible(), true);
  responses.push({ id: 'group-allowed', text: '[{"episode":1,"content":"晴天。"}]', usage: { prompt_tokens: 10, completion_tokens: 20 } });
  const run = await finish(await submit('group-allowed', 201, 'script_writing', { input: { premise: '风停了', episode_count: 5 } }));
  assert.equal(run.status, 'completed', run.error_msg);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].body.max_tokens, 11000);
  const frozen = billing.getAuthorization(f.db, run.billing_authorization_id).snapshot;
  assert.equal(frozen.usage.output_token, 11000);
  assert.ok(frozen.rates.every(rate => rate.price_book_id === complete.id));
});

test('Doubao Seed and Coze 2.2 Turbo share an Ark connection but keep separate tokens, costs and catalog entries', async t => {
  const seedFamily = 'doubao-seed-2-2-turbo';
  const seed = 'doubao-seed-2-2-turbo-261215';
  const names = { [model]: displayName, [seed]: 'Doubao-Seed-2.2-Turbo' };
  // Use a distinct mock output rate to catch pricing one model against the other.
  const seedCharges = charges.map(c => c.Type === 'InferenceCompletion' ? { ...c, Price: 0.012 } : c);
  const seedActivation = { FoundationModelName: seedFamily, State: 'Available', MultiChargeItems: [{ ChargeItems: seedCharges }] };
  const { f, admin, creator, user, route, requests, responses, submit, finish } = await fixture(t, [activation, seedActivation]);
  const old = 'doubao-seed-2-1-turbo-260628';
  await admin('POST', route + '/import', { models: [old] });
  ai.updateConfig(f.db, f.log, ai.listConfigs(f.db, 'text')[0].id, { default_model: old });
  const book = billing.savePriceBook(f.db, f.admin.id, { name: '原价目', status: 'published', provider: 'volcengine',
    items: [{ service_type: 'text', model: old, meter: 'request', unit_price: 1 }] });
  f.db.prepare('UPDATE billing_price_books SET system_managed=1 WHERE id=?').run(book.id);
  ai.createConfig(f.db, f.log, { service_type: 'model_ark_asset', provider: 'volcengine', name: '测试凭据',
    model: 'asset', settings: JSON.stringify({ access_key_id: 'fixture-ak', secret_access_key: 'fixture-sk' }) });
  const discovery = await admin('POST', route + '/fetch', { source: 'openai' });
  assert.deepEqual(Object.fromEntries(discovery.models.map(m => [m.id, m.display_name])), names);
  for (const invalid of [seedFamily, names[seed], 'doubao-seed-2.2-turbo-261215']) {
    await admin('POST', route + '/import', { models: [invalid] }, 400);
  }
  await admin('POST', route + '/import', { models: [model, seed], source: 'openai' });
  const config = ai.listConfigs(f.db, 'text')[0];
  assert.equal(config.default_model, old);
  await admin('POST', '/ai-configs/test', { config_id: config.id, model: seed });
  assert.equal(requests.length, 0);
  await admin('POST', '/admin/provider-prices/volcengine/probe', {});
  const sync = await admin('POST', '/admin/provider-prices/volcengine/sync', {});
  const path = '/admin/provider-price-syncs/' + sync.id;
  const relevant = c => [family, seedFamily].includes(c.provider_model);
  assert.equal(sync.candidates.filter(relevant).length, 6);
  for (const c of sync.candidates) {
    if (relevant(c)) assert.equal(c.billing_key, c.provider_model + '-261215');
    await admin('PATCH', path + '/candidates/' + c.id, { review_status: relevant(c) ? 'accepted' : 'rejected' });
  }
  const draft = await admin('POST', path + '/create-draft', {}, 201);
  await admin('POST', '/admin/price-books/' + draft.id + '/publish',
    { confirm: true, notify_users: false, idempotency_key: 'dual-turbo', reason: '隔离测试' });
  for (const id of [seed, model]) await admin('POST', '/admin/model-catalog',
    { service_type: 'text', model: id, display_name: names[id], status: 'active' });
  billing.adjustBalance(f.db, f.admin.id, user.id, 100, 'fixture');
  const usage = { prompt_tokens: 1000, prompt_tokens_details: { cached_tokens: 200 }, completion_tokens: 120 };
  for (const [id, amount] of [[seed, 3870], [model, 4230]]) {
    responses.push({ id: 'reply-' + id, text: '[{"episode":1,"title":"海风","content":"涨潮了。"}]', usage });
    const run = await finish(await submit('both-' + id, 201, 'script_writing', { model: id }));
    assert.equal(run.status, 'completed', run.error_msg);
    const { body } = requests.at(-1);
    assert.equal(body.model, id);
    assert.deepEqual(body.thinking, { type: 'disabled' });
    assert.equal(body.stream_options, undefined);
    assert.equal(body.temperature, undefined);
    const row = f.db.prepare('SELECT * FROM billing_usage_logs WHERE authorization_id=?').get(run.billing_authorization_id);
    assert.equal(row.charged_micro, amount);
    assert.equal(row.provider_request_id, 'reply-' + id);
    const at = '2026-12-16T00:00:00Z';
    assert.equal(costRates.estimate({ model: id, provider: 'volcengine', price_at: at,
      usage: { input_token: 800, cache_token: 200, output_token: 120 } },
    [{ id: 'daily', fetched_at: at, day: '2026-12-16', items: [activation, seedActivation] }]).amount_micro, amount);
  }
  await f.restart();
  const available = await creator('GET', '/models/available');
  for (const id of [seed, model]) assert.ok(available.some(r => r.model === id && r.config_id === config.id), id);
  const restored = ai.listConfigs(f.db, 'text')[0];
  assert.ok(restored.model.includes(old));
  assert.equal(restored.default_model, old);
});

test('Coze contract rates handle flat and grouped charges without borrowing other modes or malformed tiers', () => {
  const flat = { FoundationModelName: family, ChargeItems: charges };
  const at = '2026-12-16T00:00:00Z';
  for (const item of [flat, activation]) {
    const specs = costRates.decode(item, at);
    const usage = { input_token: 800, cache_token: 200, output_token: 120 };
    assert.equal(costRates.calculate(specs, usage).amount_micro, 4230);
    assert.equal(costRates.calculate(specs, { input_token: 1000, output_token: 100 }).amount_micro, 4500);
    const snapshot = { id: 'daily', fetched_at: at, day: '2026-12-16', items: [{ ...item, FoundationModelName: displayName }] };
    assert.equal(costRates.estimate({ model, provider: 'volcengine', price_at: at, usage }, [snapshot]).amount_micro, 4230);
  }
  const input = charge('InferencePrompt', 0.0025);
  const output = charge('InferenceCompletion', 0.014);
  const groups = ChargeItems => [{ ChargeItems }];
  const discounted = prices.verifiedMultiChargeSpecs(flat, groups([input, output]));
  assert.equal(discounted.specs.find(s => s.meter === 'input_token').unitPriceMicro, 2500000);
  for (const invalid of [[input], [input, input, output], [input, { ...output, Price: null }], [input, { ...output, UnitCode: '张' }],
    [input, { ...output, Price: -1 }], [input, { ...output, Price: true }], [input, { ...output, Price: [0.015] }],
    [input, { ...output, DiscountPriceStartTime: at }], [input, output, charge('ContextSessionHit', '')],
    [input, output, charge('InferenceCacheHit', 0.0001), charge('ContextSessionHit', 0.00015)]]) {
    assert.deepEqual(prices.verifiedMultiChargeSpecs(flat, groups(invalid)), []);
  }
  assert.deepEqual(prices.verifiedMultiChargeSpecs(flat, [activation.MultiChargeItems[0], ...groups([input, output])]), []);
});
