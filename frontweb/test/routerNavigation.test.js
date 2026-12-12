import test from 'node:test'
import assert from 'node:assert/strict'
import { routes } from '../src/router/routes.js'
import { createMemoryHistory, createRouter, isNavigationFailure } from 'vue-router'
import {
  episodeFromRoute, requestedEpisode, resolveEpisode, routeDecision, routeScroll, routeViewKey, storyboardTarget,
} from '../src/utils/routePolicy.js'
import { safeRedirectPath } from '../src/utils/routeRecovery.js'

// Use the application's actual matchers and props without loading SFCs in Node.
// The production build resolves all dynamic imports.
const records = routes.map(route => ({ ...route, component: { render() {} } }))

function makeRouter(session = { token: 'present' }) {
  const router = createRouter({ history: createMemoryHistory(), routes: records })
  router.beforeEach(to => routeDecision(to, session.token, session.user))
  return router
}

test('an unauthenticated deep link survives sign-in with episode, stage, query and fragment intact', async () => {
  const session = {}
  const router = makeRouter(session)
  const dest = '/film/8?episode=21&stage=storyboard&tag=a%26b#sb-71'
  await router.push(dest)
  const login = router.currentRoute.value
  assert.equal(login.name, 'login')
  assert.equal(login.query.redirect, dest)
  session.token = 'present'
  await router.replace(safeRedirectPath(login.query.redirect))
  assert.equal(router.currentRoute.value.fullPath, dest)
  assert.equal(router.currentRoute.value.name, 'film')
})

test('entry policy honors forced password changes, ordinary users and console access', async () => {
  const session = { token: 'present', user: { must_change_password: true } }
  const router = makeRouter(session)
  for (const path of ['/', '/login', '/forgot-password', '/admin', '/film/3', '/no-such-page']) {
    await router.push(path)
    assert.equal(router.currentRoute.value.name, 'change-password', path)
  }
  session.user = { console_access: false }
  await router.push('/account')
  await router.push('/change-password')
  assert.equal(router.currentRoute.value.name, 'account')
  for (const path of ['/admin', '/admin/costs', '/admin/operations', '/admin/ownership', '/ai-config']) {
    await router.push(path)
    assert.equal(router.currentRoute.value.path, '/')
    session.user.console_access = true
    await router.push(path)
    assert.equal(router.currentRoute.value.path, path)
    session.user.console_access = false
  }
  session.token = ''
  await router.push('/forgot-password')
  assert.equal(router.currentRoute.value.meta.public, true)
})

test('malformed identifiers and unknown tools render 404 without rewriting the address on reload', async () => {
  const router = makeRouter()
  for (const path of [
    '/film/new/canvas', '/film/0', '/film/-5', '/film/9.1', '/film/9007199254740992',
    '/drama/undefined', '/creative-boards/abc', '/generation-history/bad%2Fid',
    '/media-library?drama_id=bad', '/media-library?drama_id=1&drama_id=2',
    '/free-create?sequence_id=bad', '/free-create?drama_id=5&episode_id=0', '/free-create?episode_id=7',
    '/film/1?episode=3&episode=2', '/free-create?replay_generation_id=2&replay_generation_id=3',
    '/ai-tools/video-upscale?job=a%2Fb', '/ai-tools/unsupported', '/missing?from=home#abc',
  ]) {
    await router.push(path)
    const to = router.currentRoute.value
    assert.equal(to.name, 'not-found', path)
    // Vue Router may canonicalize escaping in the query (e.g. %2F to /).
    assert.equal(to.path, router.resolve(path).path)
    assert.deepEqual(to.query, router.resolve(path).query)
    assert.equal(to.hash, router.resolve(path).hash)
    const restored = makeRouter()
    await restored.push(to.fullPath)
    assert.equal(restored.currentRoute.value.fullPath, to.fullPath)
    assert.equal(restored.currentRoute.value.name, 'not-found')
  }
})

test('known paths preserve query case, legacy links and tool-specific props', async () => {
  const router = makeRouter()
  for (const [input, expected] of [
    ['/FILM/NEW/', '/film/new'],
    ['/Film/34/Canvas/?episode_id=4&ref=Ab#X', '/film/34/canvas?episode_id=4&ref=Ab#X'],
    ['/LOGIN/?redirect=/admin', '/'],
    ['/login?redirect=/LOGIN/', '/'],
    ['/free-create?drama_id=9&episode_id=17', '/free-create?drama_id=9&episode_id=17'],
    ['/ai-tools/video-upscale?job=21ac-ABC', '/ai-tools/video-upscale?job=21ac-ABC'],
  ]) {
    await router.push(input)
    assert.equal(router.currentRoute.value.fullPath, expected)
  }
  for (const kind of ['script-analysis', 'script-analysis-stream', 'script-writing', 'reverse-prompt']) {
    await router.push('/ai-tools/' + kind.toUpperCase())
    const to = router.currentRoute.value
    assert.equal(to.name, 'tool-workbench')
    assert.equal(to.matched[0].props.default(to).kind, kind.replaceAll('-', '_'))
  }
  for (const media of ['image', 'video']) {
    const to = router.resolve('/ai-tools/' + media + '-generation')
    assert.equal(to.matched[0].props.default.media, media)
  }
})

test('a cancelled navigation preserves document, episode and pending edits', async () => {
  const router = makeRouter()
  await router.push('/film/3?episode=8&stage=script')
  router.beforeEach(() => false)
  const result = await router.replace('/film/3?episode=9&stage=resources')
  assert.ok(isNavigationFailure(result))
  assert.equal(router.currentRoute.value.fullPath, '/film/3?episode=8&stage=script')
})

test('changing documents resets views, in-document filters preserve them, history restores scroll', () => {
  const router = makeRouter()
  const resolve = path => router.resolve(path)
  for (const [from, to] of [
    ['/drama/1', '/drama/2'], ['/film/1', '/film/2'], ['/film/1/canvas', '/film/2/canvas'],
    ['/creative-boards/1', '/creative-boards/2'], ['/generation-history/1', '/generation-history/2'],
    ['/ai-tools/script-writing', '/ai-tools/script-analysis'], ['/ai-tools/image-generation', '/ai-tools/video-generation'],
    ['/free-create?sequence_id=100', '/free-create?sequence_id=101'],
    ['/free-create?media_url=/static/a&media_type=video', '/free-create?media_url=/static/a&media_type=audio'],
    ['/free-create?asset_id=3', '/free-create?assets=1,2'], ['/media-library?drama_id=4', '/media-library?drama_id=5'],
  ]) {
    assert.notEqual(routeViewKey(resolve(from)), routeViewKey(resolve(to)))
    assert.deepEqual(routeScroll(resolve(to), resolve(from)), { left: 0, top: 0 })
    const saved = { left: 0, top: 933 }
    assert.equal(routeScroll(resolve(to), resolve(from), saved), saved)
  }
  for (const [from, to] of [
    ['/film/1?episode=3', '/film/1?episode=4&stage=storyboard#sb-55'],
    ['/drama/2?tab=resources', '/drama/2?tab=info'], ['/admin', '/admin?tab=production'],
  ]) {
    assert.equal(routeViewKey(resolve(from)), routeViewKey(resolve(to)))
    assert.equal(routeScroll(resolve(to), resolve(from)), false)
  }
})

test('episode ids take priority over numbers and a hash-only link finds its containing episode', () => {
  const list = [
    { id: 3, episode_number: 1 },
    { id: 22, episode_number: 2, storyboards: [{ id: 71 }] },
    { id: 91, episode_number: 3 },
  ]
  assert.equal(resolveEpisode(list, 3), list[0])
  assert.equal(episodeFromRoute(list, { episode_id: '2' }, ''), list[1])
  assert.equal(episodeFromRoute(list, { episode: '91', episode_id: '22' }, '#sb-71'), list[2])
  assert.equal(episodeFromRoute(list, {}, '#sb-71'), list[1])
  assert.equal(episodeFromRoute(list, {}, '#sb-72'), null)
  assert.equal(requestedEpisode({ episode: ['1', '2'] }), null)
  assert.equal(storyboardTarget('#sb-71'), 71)
  for (const hash of ['#sb-', '#sb-00', '#sb-2.2', '#other-8', '#sb-2x']) assert.equal(storyboardTarget(hash), null)
})

test('unsafe or looping login destinations fall back to a local page', () => {
  for (const url of ['//other.example', '/..//other.example', '/\\other.example', '/LOGIN/', '/a/../login#x', ['/film/2']]) {
    assert.equal(safeRedirectPath(url, '/account'), '/account')
  }
})
