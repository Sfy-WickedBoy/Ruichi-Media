import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8')
const startupScript = html.match(/<script id="app-startup-recovery">([\s\S]*?)<\/script>/)[1]

test.beforeEach(t => t.mock.timers.enable({ apis: ['setTimeout'] }))

function boot(values = new Map(), { readyState = 'complete', storageBlocked = false } = {}) {
  const window = new EventTarget()
  const document = new EventTarget()
  const entry = {}
  const button = new EventTarget()
  const app = { hidden: false }
  button.focus = () => { document.activeElement = button }
  const panel = { hidden: true, querySelector: () => button }
  let reloads = 0

  window.location = { reload: () => { reloads += 1 } }
  document.querySelector = () => entry
  document.getElementById = id => id === 'app' ? app : panel
  document.readyState = readyState
  const sessionStorage = {
    getItem(key) {
      if (storageBlocked) throw new Error('Session storage is unavailable')
      return values.get(key) ?? null
    },
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key),
  }

  runInNewContext(startupScript, { window, document, sessionStorage, setTimeout, clearTimeout })

  return {
    window, document, button, app, panel, entry,
    get reloads() { return reloads },
    fail(target = entry) {
      const event = new Event('error')
      Object.defineProperty(event, 'target', { value: target })
      window.dispatchEvent(event)
    },
  }
}

test('automatic startup reload runs once and successful mount resets it', () => {
  const values = new Map()
  const first = boot(values)
  first.fail({})
  assert.equal(first.reloads, 0)
  first.fail()
  assert.equal(first.reloads, 1)
  assert.equal(first.panel.hidden, true)

  const second = boot(values)
  second.window.dispatchEvent(new Event('lmd:app-mounted'))
  assert.equal(values.size, 0)
  second.fail()
  assert.equal(second.reloads, 0)
  assert.equal(second.panel.hidden, true)
  const later = boot(values)
  later.fail()
  assert.equal(later.reloads, 1)
})

test('persistent entry failure offers a manual retry after the panel is parsed', () => {
  const values = new Map()
  boot(values).fail()
  const second = boot(values, { readyState: 'loading' })
  second.fail()
  assert.equal(second.reloads, 0)
  assert.equal(second.panel.hidden, true)
  second.document.readyState = 'interactive'
  second.document.dispatchEvent(new Event('readystatechange'))
  assert.equal(second.panel.hidden, false)
  assert.equal(second.app.hidden, true)
  assert.equal(second.document.activeElement, second.button)
  second.button.dispatchEvent(new Event('click'))
  assert.equal(second.reloads, 1)
})

function observeMessages(page) {
  const title = {}
  const message = {}
  const elements = { '#app-startup-error h1': title, '#app-startup-error p': message }
  page.document.querySelector = selector => elements[selector] || page.entry
  return { title, message }
}

test('a stalled dependency retries once before DOMContentLoaded and a late mount restores the app', t => {
  const values = new Map()
  const first = boot(values, { readyState: 'interactive' })
  t.mock.timers.tick(14999)
  assert.equal(first.reloads, 0)
  t.mock.timers.tick(1)
  assert.equal(first.reloads, 1)
  first.fail()
  first.window.dispatchEvent(new Event('lmd:app-mounted'))
  assert.equal(first.reloads, 1)
  assert.equal(values.size, 1, 'a mount racing the reload must not reset the retry limit')

  const second = boot(values, { readyState: 'interactive' })
  const { title, message } = observeMessages(second)
  t.mock.timers.tick(60000)
  assert.equal(second.reloads, 0)
  assert.equal(second.panel.hidden, false)
  assert.equal(second.app.hidden, true)
  assert.match(title.textContent, /加载较慢/)
  assert.match(message.textContent, /继续等待/)
  assert.equal(second.document.activeElement, second.button)
  second.window.dispatchEvent(new Event('lmd:app-mounted'))
  assert.equal(second.panel.hidden, true)
  assert.equal(second.app.hidden, false)
  assert.equal(values.size, 0)
})

test('entry errors and stalled requests share one retry and still allow a manual reload', t => {
  const values = new Map()
  const first = boot(values)
  first.fail()
  const second = boot(values, { readyState: 'interactive' })
  t.mock.timers.tick(30000)
  assert.equal(first.reloads, 1)
  assert.equal(first.panel.hidden, true)
  assert.equal(second.reloads, 0)
  assert.equal(second.panel.hidden, false)
  assert.equal(second.app.hidden, true)
  assert.equal(second.document.activeElement, second.button)
  second.button.dispatchEvent(new Event('click'))
  assert.equal(second.reloads, 1)
})

test('a late download failure replaces the wait message without another reload or duplicate click handler', t => {
  const page = boot(new Map(), { storageBlocked: true, readyState: 'interactive' })
  const { title, message } = observeMessages(page)
  t.mock.timers.tick(15000)
  assert.match(message.textContent, /继续等待/)
  page.fail({})
  assert.match(message.textContent, /继续等待/)
  page.fail()
  assert.match(title.textContent, /加载失败/)
  assert.doesNotMatch(message.textContent, /继续等待/)
  assert.equal(page.reloads, 0)
  page.button.dispatchEvent(new Event('click'))
  assert.equal(page.reloads, 1)
})

test('loaded modules, mounted workspaces and departing pages do not time out', t => {
  const loaded = boot()
  loaded.document.dispatchEvent(new Event('DOMContentLoaded'))
  const mounted = boot()
  mounted.window.dispatchEvent(new Event('lmd:app-mounted'))
  const leaving = boot()
  leaving.window.dispatchEvent(new Event('pagehide'))
  t.mock.timers.tick(60000)
  for (const page of [loaded, mounted, leaving]) {
    assert.equal(page.reloads, 0)
    assert.equal(page.panel.hidden, true)
  }
})

test('a timeout without session storage stays recoverable without automatically refreshing', t => {
  const page = boot(new Map(), { storageBlocked: true, readyState: 'interactive' })
  t.mock.timers.tick(60000)
  assert.equal(page.reloads, 0)
  assert.equal(page.panel.hidden, false)
  page.button.dispatchEvent(new Event('click'))
  assert.equal(page.reloads, 1)
})

test('failed startup still offers a manual retry when session storage is unavailable', () => {
  const page = boot(new Map(), { storageBlocked: true })
  page.fail()
  assert.equal(page.reloads, 0)
  assert.equal(page.panel.hidden, false)
  assert.equal(page.app.hidden, true)
})
