const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { modelCatalogFixture } = require('./helpers/modelCatalogFixture');
const { seedHistoricalCosts } = require('./helpers/historicalCostFixture');

function command(action, expected_state) {
  return { action, expected_state, confirm: true, reason: '交接核对', idempotency_key: randomUUID() };
}

async function setup(t) {
  const f = await modelCatalogFixture();
  t.after(() => f.close());
  const login = (username) => f.request('POST', '/auth/login', { username, password: 'fixture-password' });
  const admin = (await login(f.admin.username)).cookie;
  const api = async (method, path, body, status = 200) => {
    const r = await f.request(method, '/admin/' + path, body, admin);
    assert.equal(r.status, status, path + ': ' + JSON.stringify(r.body.error));
    return r.body.data;
  };
  const user = await api('POST', 'users', { username: 'member', password: 'fixture-password' }, 201);
  const session = await login(user.username);
  const path = 'users/' + user.id;
  return { f, login, api, user, session, path };
}

function history(db) {
  return ['dramas', 'billing_transactions', 'billing_usage_logs', 'billing_accounts', 'organization_billing_accounts',
    'customer_organization_memberships'].map(table => db.prepare('SELECT * FROM ' + table + ' ORDER BY rowid').all());
}

test('operator only, self and last admin protected, deactivation revokes cookies and tokens permanently', async t => {
  const { f, login, api, user, session, path } = await setup(t);
  const route = path + '/lifecycle';
  const disable = command('disable', 'active');
  const me = () => f.request('GET', '/auth/me', undefined, session.cookie);
  const byHeader = () => f.request('GET', '/auth/me', undefined, null, { 'X-LMD-Session': session.body.data.token });
  assert.equal((await me()).status, 200);
  assert.equal((await byHeader()).status, 200);
  assert.equal((await f.request('POST', '/admin/' + route, disable)).status, 401);
  assert.equal((await f.request('POST', '/admin/' + route, disable, session.cookie)).status, 403);
  const own = 'users/' + f.admin.id;
  await api('POST', own + '/lifecycle', disable, 400);
  await api('POST', own + '/lifecycle', command('archive', 'active'), 400);
  await api('PATCH', own, { is_active: false }, 400);
  await api('PATCH', own, { role: 'user' }, 400);
  for (const bad of [{ confirm: false }, { reason: '  ' }, { expected_state: 'disabled' }, { action: 'delete' }]) {
    await api('POST', route, { ...disable, ...bad }, 400);
  }
  await api('POST', route, disable);
  assert.equal((await me()).status, 401);
  assert.equal((await byHeader()).status, 401);
  assert.equal((await login(user.username)).status, 401);
  await api('POST', route, command('enable', 'disabled'));
  assert.equal((await me()).status, 401);
  assert.equal((await byHeader()).status, 401);
  const next = await login(user.username);
  assert.equal(next.status, 200);
  await api('PATCH', path, { is_active: false });
  await api('PATCH', path, { is_active: true });
  assert.equal((await f.request('GET', '/auth/me', undefined, next.cookie)).status, 401);
  assert.equal((await login(user.username)).status, 200);
});

test('soft deletion survives restart, retains history and user identity, restore requires separate enable', async t => {
  const { f, login, api, user, path, session } = await setup(t);
  seedHistoricalCosts(f.db, user.id);
  await api('PUT', 'ownership/individual-customers/' + user.id);
  const before = history(f.db);
  const route = path + '/lifecycle';
  const archive = command('archive', 'active');
  await api('POST', route, archive);
  await f.restart();
  assert.equal((await api('GET', 'users')).some(u => u.id === user.id), false);
  const archived = (await api('GET', 'users?include_archived=1')).find(u => u.id === user.id);
  assert.equal(archived.is_active, false);
  assert.match(archived.archived_at, /Z$/);
  assert.equal((await api('GET', 'ownership')).individual_customers[0].archived_at, archived.archived_at);
  assert.equal((await login(user.username)).status, 401);
  await api('PATCH', path, { is_active: true }, 400);
  await api('POST', path + '/reset-password', { confirm: true }, 400);
  await api('POST', route, command('enable', 'archived'), 400);
  await api('POST', route, command('restore', 'archived'));
  assert.equal((await api('POST', route, archive)).replayed, true);
  assert.equal((await login(user.username)).status, 401);
  assert.equal((await api('GET', 'users')).find(u => u.id === user.id).is_active, false);
  await api('POST', route, command('enable', 'disabled'));
  assert.equal((await f.request('GET', '/auth/me', undefined, session.cookie)).status, 401);
  const fresh = await login(user.username);
  assert.equal(fresh.body.data.user.id, user.id);
  assert.equal((await f.request('GET', '/dramas/73', undefined, fresh.cookie)).status, 200);
  assert.deepEqual(history(f.db), before);
  const logs = f.db.prepare("SELECT * FROM billing_audit_logs WHERE action='user.archive'").all();
  assert.equal(logs.length, 1);
  assert.equal(logs[0].actor_user_id, f.admin.id);
  assert.equal(JSON.parse(logs[0].detail_json).reason, archive.reason);
});

test('customer archive isolates shared spending without disabling members or changing historic ownership', async t => {
  const { f, api, user, session } = await setup(t);
  const config_tenant_id = (await api('GET', 'tenants'))[0].id;
  const org = { name: '隔离客户', config_tenant_id };
  const { id } = await api('POST', 'customer-organizations', org, 201);
  const path = 'customer-organizations/' + id;
  const members = { members: [{ user_id: user.id, role: 'organization_admin' }] };
  await api('PUT', path + '/members', members);
  await api('POST', path + '/balance-adjustments', { amount_credits: 32, reason: 'fixture', idempotency_key: randomUUID() });
  seedHistoricalCosts(f.db, user.id);
  await api('PUT', 'ownership/projects/73', { scope: 'external', organization_id: id });
  const before = history(f.db);
  const balance = () => f.request('GET', '/billing/me', undefined, session.cookie);
  assert.equal((await balance()).status, 200);
  await api('POST', path + '/lifecycle', command('archive', 'active'));
  await f.restart();
  assert.equal((await f.request('GET', '/auth/me', undefined, session.cookie)).status, 200);
  assert.match((await balance()).body.error.message, /停用/);
  assert.equal((await api('GET', 'customer-organizations')).length, 0);
  const customer = (await api('GET', 'customer-organizations?include_archived=1'))[0];
  assert.equal(customer.status, 'disabled');
  assert.match(customer.archived_at, /Z$/);
  assert.equal((await api('GET', 'ownership')).customers[0].projects[0].id, 73);
  await api('PATCH', path, org, 400);
  await api('PUT', path + '/members', { members: [] }, 400);
  await api('POST', path + '/lifecycle', command('restore', 'archived'));
  assert.equal((await api('GET', path)).status, 'disabled');
  assert.deepEqual(history(f.db), before);
  await api('PATCH', path, { ...org, status: 'active' });
  assert.equal((await balance()).status, 200);
});
