import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import { loginRouteForCurrentLocation } from '../src/utils/routeRecovery.js'
import { restoreMediaSession } from '../src/utils/mediaSession.js'
import { readAuthUser, readSessionToken } from '../src/utils/authUser.js'
import { createClientRequestId } from '../src/utils/requestId.js'

const source = readFileSync(new URL('../src/utils/request.js', import.meta.url), 'utf8')
  .replace(/^import .*\r?\n/gm, '').replace('export default request', '')

function client() {
  const state = { token: 'old', probes: 0, redirects: [], retries: [], warnings: [], writes: [], probe: Promise.withResolvers() }
  const request = config => {
    state.retries.push(state.prepare(config))
    return Promise.resolve('retried')
  }
  request.interceptors = {
    request: { use(fn) { state.prepare = fn } },
    response: { use(_ok, reject) { state.reject = reject } },
  }
  const location = {
    pathname: '/film/3', search: '?episode=7', hash: '#sb-42',
    replace(url) { state.redirects.push(url) },
  }
  vm.runInNewContext(source, {
    axios: {
      create: () => request, isCancel: error => error.code === 'ERR_CANCELED',
      get(url, config) {
        assert.equal(url, '/api/v1/auth/me')
        assert.equal(config.headers?.['X-LMD-Session'], undefined)
        assert.match(config.headers['X-Request-ID'], /^[\w-]{36}$/)
        assert.equal(config.withCredentials, true)
        assert.ok(config.timeout > 0 && config.timeout <= 6000)
        state.probes++
        return state.probe.promise
      },
    },
    localStorage: { removeItem(key) { if (key === 'lmd_auth_token') state.token = '' } },
    window: { location }, ElMessage: { error: message => state.warnings.push(message) },
    readSessionToken: () => state.token, readAuthUser: () => ({ id: 7 }), writeAuthUser: user => state.writes.push(user),
    loginRouteForCurrentLocation, createClientRequestId,
  })
  state.send = (url = '/dramas/3', options = {}) => state.prepare({ url, headers: {}, ...options })
  state.fail = (config, status = 401, data) => state.reject({ config, response: { status, data } })
  return state
}

test('simultaneous 401s share one cookie probe and retry once each without the stale header', async () => {
  const c = client()
  const config = c.send()
  assert.equal(config.headers['X-LMD-Session'], 'old')
  const pending = [c.fail(config), c.fail(c.send('/videos')), c.fail(c.send('/auth/session-cookie'))]
  assert.equal(c.probes, 1)
  c.probe.resolve({ status: 200, data: { data: { id: 7 } } })
  const results = await Promise.all(pending)
  assert.equal(results[2].message, 'SESSION_COOKIE_REFRESHED')
  assert.equal(c.retries.length, 2)
  for (const retry of c.retries) {
    assert.equal(retry._lmdAuthRecovery, true)
    assert.equal(retry.headers['X-LMD-Session'], undefined)
  }
  assert.equal(c.send().headers['X-LMD-Session'], undefined)
  assert.equal(c.token, 'old')
  await assert.rejects(c.fail(c.retries[0]))
  assert.equal(c.probes, 1)
  assert.equal(c.token, '')
  assert.deepEqual(c.redirects, ['/login?redirect=%2Ffilm%2F3%3Fepisode%3D7%23sb-42'])
})

test('a change of account during a probe blocks stale retries and forced password redirects', async () => {
  const c = client()
  const config = c.send()
  const pending = c.fail(config)
  c.token = 'new'
  c.probe.resolve({ status: 200, data: { data: { id: 7 } } })
  await assert.rejects(pending)
  await assert.rejects(c.fail(config, 403, { error: { code: 'PASSWORD_CHANGE_REQUIRED' } }))
  assert.equal(c.token, 'new')
  assert.equal(c.send().headers['X-LMD-Session'], 'new')
  assert.deepEqual([c.retries, c.redirects, c.writes], [[], [], []])
})

test('cookie recovery never replays a request as another account or on a malformed success', async () => {
  for (const id of [8, null]) {
    const c = client()
    const pending = c.fail(c.send('/projects', { method: 'post' }))
    c.probe.resolve({ status: 200, data: { data: { id } } })
    await assert.rejects(pending)
    assert.deepEqual(c.retries, [])
    assert.equal(c.token, id === 8 ? '' : 'old')
    assert.equal(c.redirects.length, id === 8 ? 1 : 0)
  }
})

test('network problems, cancellations and a failed sign-in are not a logout', async () => {
  const c = client()
  await assert.rejects(c.reject({ code: 'ERR_CANCELED' }))
  assert.deepEqual(c.warnings, [])
  await assert.rejects(c.fail(c.send('/auth/login', { errorHandledLocally: true })))
  assert.equal(c.probes, 0)
  const pending = c.fail(c.send())
  c.probe.reject(new Error('offline'))
  await assert.rejects(pending)
  assert.equal(c.token, 'old')
  assert.deepEqual(c.redirects, [])
  const ctrl = new AbortController()
  c.probe = Promise.withResolvers()
  const cancelled = c.fail(c.send('/videos', { signal: ctrl.signal }))
  ctrl.abort()
  c.probe.resolve({ status: 401 })
  await assert.rejects(cancelled)
  assert.equal(c.token, 'old')
  assert.deepEqual(c.retries, [])
})

test('simultaneous expired-session responses redirect once, preserving the exact destination', async () => {
  const c = client()
  const pending = Promise.allSettled([c.fail(c.send()), c.fail(c.send('/assets'))])
  c.probe.resolve({ status: 401 })
  assert.ok((await pending).every(item => item.status === 'rejected'))
  assert.equal(c.token, '')
  assert.equal(c.probes, 1)
  assert.deepEqual(c.redirects, ['/login?redirect=%2Ffilm%2F3%3Fepisode%3D7%23sb-42'])
})

test('denied browser storage does not crash router or display identity reads', t => {
  const old = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw new Error('blocked') } })
  t.after(() => {
    if (old) Object.defineProperty(globalThis, 'localStorage', old)
    else delete globalThis.localStorage
  })
  assert.equal(readSessionToken(), '')
  assert.equal(readAuthUser(), null)
})

function mediaFixture() {
  const pending = Promise.withResolvers()
  let listener
  const doc = {
    baseURI: 'http://localhost/film/1', location: { origin: 'http://localhost' },
    addEventListener(name, fn, capture) { assert.equal(name, 'error'); assert.ok(capture); listener = fn },
    removeEventListener(name, fn) { assert.equal(fn, listener); listener = null },
  }
  const f = {
    token: 'first', pending, active: () => !!listener, retries: [], delayed: [], failures: [],
    start() {
      return restoreMediaSession({ post: () => pending.promise }, () => f.token, doc)
    },
    fail(tagName, src) {
      const el = {
        tagName, isConnected: true,
        get src() { return src },
        set src(value) { f.retries.push(value) },
        load() { f.retries.push(src) },
        dispatchEvent(event) { f.failures.push([src, event.type]) },
      }
      listener?.({ target: el, stopImmediatePropagation() { f.delayed.push(src) } })
      return el
    },
  }
  return f
}

test('only failed, still-mounted local media are retried once when the cookie arrives', async () => {
  const f = mediaFixture()
  const done = f.start()
  assert.equal(f.active(), true)
  f.fail('IMG', '/static/a.jpg')
  f.fail('VIDEO', '/static/a.mp4')
  f.fail('AUDIO', '/static/b.mp3')
  f.fail('IMG', '/static/removed.jpg').isConnected = false
  f.fail('IMG', 'https://other.example/static/a.jpg')
  f.fail('SCRIPT', '/static/not-media.js')
  f.fail('IMG', '/brand/logo.png')
  assert.deepEqual(f.delayed, ['/static/a.jpg', '/static/a.mp4', '/static/b.mp3', '/static/removed.jpg'])
  f.pending.resolve()
  await done
  assert.equal(f.active(), false)
  assert.deepEqual(f.retries, ['/static/a.jpg', '/static/a.mp4', '/static/b.mp3'])
})

test('anonymous entry, a failed refresh and switching accounts never fetch old media', async () => {
  for (const scenario of ['anonymous', 'offline', 'signout']) {
    const f = mediaFixture()
    if (scenario === 'anonymous') f.token = ''
    const done = f.start()
    f.fail('IMG', '/static/a.jpg')
    if (scenario === 'signout') f.token = 'other'
    if (scenario === 'offline') f.pending.reject(new Error('offline'))
    else f.pending.resolve()
    await done
    assert.equal(f.active(), false)
    assert.deepEqual(f.retries, [])
    assert.deepEqual(f.failures, scenario === 'offline' ? [['/static/a.jpg', 'error']] : [])
  }
})
