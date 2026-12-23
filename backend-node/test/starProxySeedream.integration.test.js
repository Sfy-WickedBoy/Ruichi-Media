'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const sharp = require('sharp');
const { modelCatalogFixture } = require('./helpers/modelCatalogFixture');
const { hashUserId } = require('../src/services/providerUserIdentifier');
const { buildCandidates } = require('../src/services/richbestPricingService');
const { RELAY_MODEL: pro, RELAY_STANDARD: standard, context } = require('../src/services/seedreamProPricing');

process.env.MINIDRAMA_PROFILE = 'dev';
process.env.CFG_STORAGE__TYPE = 'local';

function price(dimension, amount) {
  return { metric: 'image', dimension, unit_size: 1, list_price_yuan: amount, effective_price_yuan: amount };
}
const base = { configured: true, currency: 'CNY', tax_inclusive: false, modality: 'image' };
const data = [
  { ...base, id: standard, prices: [price(null, '0.200000')] },
  { ...base, id: pro, prices: [price('input:after_first', '0.020000'), price('output:gt2610000', '0.600000'), price('output:le2610000', '0.300000')] },
  { ...base, id: 'gpt-image-2', configured: false, prices: [] },
];

test('Star Proxy rejects partial, duplicated, unrecognized and inconsistent Seedream tiers as a group', () => {
  const [input, high, low] = data[1].prices;
  for (const prices of [[input, high], [high, low], [input, low, low], [input, low, high, high],
    [input, high, { ...low, unit_size: 10 }], [input, high, { ...low, currency: 'USD' }],
    [input, high, price('output:le2610001', '0.300000')], [input, low, { ...high, effective_price_yuan: '0.100000' }]]) {
    const rows = buildCandidates([{ ...data[1], prices }], { discountBps: 10000, connectionId: 3,
      resolveTarget: model => ({ billing_key: model, configuredTypes: ['image'] }) });
    assert.ok(rows.length && rows.every(row => row.mapping_status === 'unmapped' && row.new_unit_price_micro == null));
  }
});

test('Star Proxy uses the selected project, authenticates, quotes, generates, reconciles and survives restarts over HTTP', async () => {
  const f = await modelCatalogFixture();
  const storage = path.join(f.root, 'storage');
  process.env.CFG_STORAGE__LOCAL_PATH = storage;
  fs.mkdirSync(storage, { recursive: true });
  const makePng = width => sharp({ create: { width, height: 1500, channels: 3, background: 'teal' } }).png().toBuffer();
  const small = await makePng(1740);
  const large = await makePng(1741);
  fs.writeFileSync(path.join(storage, 'one.png'), small);
  fs.writeFileSync(path.join(storage, 'two.png'), large);
  const calls = [];
  const keys = [];
  let mode = 'success';
  const fixture = http.createServer(async (req, res) => {
    keys.push(req.headers.authorization);
    res.setHeader('content-type', 'application/json');
    if (req.url === '/v1/pricing') {
      res.setHeader('x-request-id', 'prices-selected');
      return res.end(JSON.stringify({ data, month: '2026-12', currency: 'CNY', discount_bps: 10000, billing_enabled: true }));
    }
    if (req.url !== '/v1/images/generations') { res.statusCode = 404; return res.end('{}'); }
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    calls.push({ body, key: req.headers['idempotency-key'] });
    res.setHeader('x-request-id', 'result-' + calls.length);
    if (typeof mode === 'number') {
      res.statusCode = mode;
      return res.end(mode === 409 ? '{"error":{"code":"idempotency_outcome_unknown"}}' : '{}');
    }
    const usage = { input_images: mode === 'mismatch' ? 5 : (body.image?.length || 0), output_images: 1 };
    res.end(JSON.stringify({ usage, data: [{ b64_json: (mode === 'large' ? large : small).toString('base64') }] }));
  });
  try {
    fixture.listen(0, '127.0.0.1');
    await once(fixture, 'listening');
    const origin = 'http://127.0.0.1:' + fixture.address().port;
    const login = await f.request('POST', '/auth/login', { username: f.admin.username, password: 'fixture-password' }, null, { 'X-Request-ID': randomUUID() });
    assert.equal(login.status, 200);
    let session = login.cookie;
    const call = async (method, route, body, expected) => {
      const r = await f.request(method, route, body, session, { 'X-Request-ID': randomUUID() });
      assert.ok(expected ? r.status === expected : r.status >= 200 && r.status < 300, route + ' ' + JSON.stringify(r.body).slice(0, 500));
      return r.body.data;
    };
    const post = (route, body, status) => call('POST', route, body, status);
    async function connect(name, models) {
      const conn = await post('/admin/provider-connections', { name, provider: 'richbest', base_url: origin + '/v1', api_key: name });
      await post('/admin/model-discovery/provider-' + conn.id + '/import', { models, capabilities: Object.fromEntries(models.map(m => [m, 'image'])) });
      return conn.id;
    }
    const old = await connect('old-project-key', ['gpt-image-2']);
    const selected = await connect('chosen-project-key', [standard, pro]);
    assert.notEqual(old, selected);
    const sync = (id, status) => post('/admin/provider-prices/richbest/sync', { provider_connection_id: id }, status);
    await sync(0, 400);
    await sync([selected], 400);
    await sync(98765, 400);
    const priced = await sync(selected);
    assert.deepEqual(keys, ['Bearer chosen-project-key']);
    assert.equal(priced.candidate_count, 3);
    assert.equal(priced.mapped_count, 3);
    assert.ok(priced.candidates.every(row => JSON.parse(row.new_conditions_json).provider_connection_id === selected));
    const source = f.db.prepare('SELECT * FROM provider_price_syncs WHERE id=?').get(priced.id);
    assert.deepEqual(JSON.parse(source.provider_request_ids_json), ['prices-selected']);
    assert.equal(f.db.prepare('SELECT provider_connection_id FROM ai_service_configs WHERE id=?').get(source.source_config_id).provider_connection_id, selected);
    const prefix = '/admin/provider-price-syncs/' + priced.id;
    assert.equal((await post(prefix + '/accept-mapped', {})).accepted_count, 3);
    const draft = await post(prefix + '/create-draft', {});
    await post('/admin/price-books/' + draft.id + '/publish', { confirm: true, reason: 'HTTP fixture', idempotency_key: randomUUID(), notify_users: false });
    for (const model of [standard, pro]) await post('/admin/model-catalog', { service_type: 'image', model, status: 'active' });
    for (const [size, count, amount] of [['1740x1500', 0, 30], ['1740x1500', 1, 30], ['1741x1500', 2, 62], ['2K', 10, 78]]) {
      const quote = await post('/billing/quotes', { service_type: 'image', model: pro, usage: { image: 1 },
        pricing_context: context({ size, reference_images: Array(count).fill('one.png') }) });
      assert.equal(quote.amount, amount);
    }
    await post('/billing/quotes', { service_type: 'image', model: pro, usage: { image: 1 },
      pricing_context: context({ size: '2K', layer_decomposition: true }) }, 400);
    await post('/admin/users/' + f.admin.id + '/balance-adjustments', { amount_credits: 900, operation: 'grant', idempotency_key: randomUUID(), reason: 'Isolated generation tests' });
    let project = await post('/dramas', { title: 'Star Proxy' });
    let actor = f.admin;
    async function generate(model, refs, response, expectedStatus = 'completed') {
      mode = response;
      const body = { drama_id: project.id, model, reference_images: refs, size: '1740x1500', prompt: 'Teal square', user: 'ignore-client', safety_identifier: 'ignore-client',
        ...(model === standard ? { service_type: 'storyboard_image' } : {}), idempotency_key: randomUUID() };
      const n = calls.length;
      const created = await post('/images', body, 201);
      let record;
      for (let i = 0; i < 160; i++) {
        record = await call('GET', '/images/' + created.id);
        if (['completed', 'failed'].includes(record.status)) break;
        await delay(25);
      }
      assert.equal(record.status, expectedStatus, record.error_msg);
      assert.equal((await post('/images', body, 200)).id, created.id);
      assert.equal(calls.length, n + 1);
      const request = calls.at(-1);
      assert.equal(request.body.safety_identifier, hashUserId(actor.id));
      assert.equal(request.body.user, undefined);
      assert.ok(request.key);
      assert.equal(request.body.image?.length || 0, refs.length);
      const id = f.db.prepare('SELECT billing_authorization_id FROM image_generations WHERE id=?').get(created.id).billing_authorization_id;
      const log = f.db.prepare('SELECT * FROM billing_usage_logs WHERE authorization_id=?').get(id);
      const review = f.db.prepare('SELECT * FROM billing_reconciliation_cases WHERE authorization_id=?').get(id);
      if (log) assert.equal(log.provider_request_id, 'result-' + calls.length);
      return { record, log, review, body, id };
    }
    const img = await generate(pro, ['one.png', 'two.png'], 'success');
    assert.equal(img.log.charged_micro, 320000);
    assert.deepEqual(JSON.parse(img.log.usage_json), { image: 1, input_image: 2, image_size: '1740x1500' });
    assert.equal(img.review.status, 'resolved');
    assert.ok(fs.existsSync(path.join(storage, img.record.local_path)));
    assert.match(img.record.image_url, /^\/static\//);
    const resized = await generate(pro, ['one.png'], 'large');
    assert.equal(resized.log.charged_micro, 600000);
    const simple = await generate(standard, ['two.png'], 'success');
    assert.equal(simple.log.charged_micro, 200000);
    assert.equal(simple.review.status, 'resolved');
    for (const response of [500, 409, 'mismatch']) {
      const pending = await generate(pro, [], response, response === 'mismatch' ? 'completed' : 'failed');
      assert.equal(pending.log, undefined);
      assert.equal(pending.review.status, 'pending');
      assert.equal(pending.review.provider_request_id, 'result-' + calls.length);
      assert.equal(f.db.prepare("SELECT COUNT(*) n FROM billing_transactions WHERE authorization_id=? AND type IN ('settlement','void')").get(pending.id).n, 0);
    }
    const denied = await generate(standard, [], 422, 'failed');
    assert.equal(denied.log, undefined);
    assert.equal(f.db.prepare("SELECT COUNT(*) n FROM billing_transactions WHERE authorization_id=? AND type='void'").get(denied.id).n, 1);
    await f.restart();
    const restored = await call('GET', '/images/' + img.record.id);
    assert.equal(restored.local_path, img.record.local_path);
    assert.equal(restored.status, 'completed');
    assert.equal((await post('/images', img.body, 200)).id, img.record.id);
    assert.equal((await post('/billing/quotes', { service_type: 'image', model: 'existing-image', usage: { image: 2 } })).amount, 2);
    assert.equal(calls.length, 7);
    actor = await post('/admin/users', { username: 'another-fixture', password: 'fixture-password' });
    await post('/admin/users/' + actor.id + '/balance-adjustments', { amount_credits: 100, operation: 'grant', idempotency_key: randomUUID(), reason: 'Isolated member' });
    session = (await f.request('POST', '/auth/login', { username: actor.username, password: 'fixture-password' }, null, { 'X-Request-ID': randomUUID() })).cookie;
    project = await post('/dramas', { title: 'Second user' });
    await generate(standard, [], 'success');
    assert.notEqual(calls.at(-1).body.safety_identifier, calls[0].body.safety_identifier);
    session = login.cookie;
    assert.equal(new Set(calls.map(r => r.key)).size, 8);
    assert.ok(keys.every(key => key === 'Bearer chosen-project-key'));
    await call('PATCH', '/admin/provider-connections/' + selected, { is_active: false });
    await sync(selected, 400);
    assert.equal(keys.length, 9);
  } finally {
    await new Promise(resolve => fixture.close(resolve));
    await f.close();
  }
});
