const test = require('node:test');
const assert = require('node:assert/strict');
const authRoutes = require('../src/routes/auth');
const { modelCatalogFixture } = require('./helpers/modelCatalogFixture');
const auth = require('../src/services/authService');

test('session-cookie refresh bridges an authenticated bearer session to protected media', () => {
  const handler = authRoutes({}).sessionCookie;
  const cookies = [];
  let result;
  const res = {
    cookie: (...args) => cookies.push(args),
    status: () => res,
    json: (body) => { result = body; },
  };
  handler({ authToken: 'verified-token', protocol: 'http', headers: {} }, res);
  assert.equal(cookies.length, 1);
  assert.equal(cookies[0][0], 'lmd_session');
  assert.equal(cookies[0][1], 'verified-token');
  assert.equal(cookies[0][2].secure, false);
  assert.equal(result.success, true);
});

test('dual origins keep sessions independent through login, refresh, account change, logout and restart', async t => {
  const prev = process.env.MINIDRAMA_HTTPS_ORIGIN;
  const priorProfile = process.env.MINIDRAMA_PROFILE;
  process.env.MINIDRAMA_PROFILE = 'dev';
  const f = await modelCatalogFixture();
  t.after(async () => {
    await f.close();
    for (const [k, v] of Object.entries({ MINIDRAMA_PROFILE: priorProfile, MINIDRAMA_HTTPS_ORIGIN: prev })) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  });
  const secure = { 'x-forwarded-proto': 'https' };
  const enable = () => { process.env.MINIDRAMA_HTTPS_ORIGIN = 'https://' + new URL(f.base).host; };
  const login = (username, headers) => f.request('POST', '/auth/login', { username, password: 'fixture-password' }, null, headers);
  const me = (cookie, headers) => f.request('GET', '/auth/me', undefined, cookie, headers);
  const second = auth.createUser(f.db, { username: 'secure-user', password: 'fixture-password' });
  process.env.MINIDRAMA_HTTPS_ORIGIN = 'https://other.invalid';
  const old = await login('catalog-admin', {});
  assert.match(old.cookie, /^lmd_session=/);
  assert.equal((await me(old.cookie, secure)).body.data.id, f.admin.id);
  enable();
  assert.equal((await me(old.cookie, secure)).status, 401);
  const next = await login('secure-user', secure);
  assert.match(next.cookie, /^__Host-lmd_session=/);
  assert.equal((await me(next.cookie, {})).status, 401);
  const both = old.cookie + '; ' + next.cookie;
  assert.equal((await me(both, {})).body.data.id, f.admin.id);
  assert.equal((await me(both, secure)).body.data.id, second.id);
  const response = await fetch(f.base + '/auth/session-cookie', {
    method: 'POST', headers: { ...secure, 'x-lmd-session': next.body.data.token },
  });
  assert.equal(response.status, 200);
  const cookie = response.headers.get('set-cookie');
  assert.ok(cookie.startsWith('__Host-lmd_session='));
  for (const flag of ['Path=/', 'Secure', 'HttpOnly']) assert.ok(cookie.split('; ').includes(flag));
  assert.ok(!/Domain=/i.test(cookie));
  await response.text();
  const changed = await f.request('PATCH', '/auth/display-name', { display_name: '独立会话' }, both, secure);
  assert.equal(changed.status, 200);
  assert.ok(changed.cookie.startsWith('__Host-lmd_session='));
  await f.restart();
  enable();
  assert.equal((await me(changed.cookie, secure)).body.data.display_name, '独立会话');
  const logout = await fetch(f.base + '/auth/logout', {
    method: 'POST', headers: { ...secure, cookie: old.cookie + '; ' + changed.cookie },
  });
  assert.equal(logout.status, 200);
  assert.match(logout.headers.get('set-cookie'), /^__Host-lmd_session=; Path=\/;.*Secure/);
  await logout.text();
  assert.equal((await me(old.cookie, {})).body.data.id, f.admin.id);
});
