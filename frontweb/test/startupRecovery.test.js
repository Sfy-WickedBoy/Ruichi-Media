import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8')
const startupScript = html.match(/<script id="app-startup-recovery">([\s\S]*?)<\/script>/)[1]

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

  runInNewContext(startupScript, { window, document, sessionStorage })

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
  second.document.dispatchEvent(new Event('DOMContentLoaded'))
  assert.equal(second.panel.hidden, false)
  assert.equal(second.app.hidden, true)
  assert.equal(second.document.activeElement, second.button)
  second.button.dispatchEvent(new Event('click'))
  assert.equal(second.reloads, 1)
})

test('failed startup still offers a manual retry when session storage is unavailable', () => {
  const page = boot(new Map(), { storageBlocked: true })
  page.fail()
  assert.equal(page.reloads, 0)
  assert.equal(page.panel.hidden, false)
  assert.equal(page.app.hidden, true)
})
