import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'

const html = readFileSync(new URL('../public/sop.html', import.meta.url), 'utf8')
const guide = name => new URL('../public/' + name, import.meta.url)

test('the public manual links to real sections and local resources', () => {
  const ids = [...html.matchAll(/ id="([^"]+)"/g)].map(match => match[1])
  assert.equal(new Set(ids).size, ids.length)
  for (const [, url] of html.matchAll(/(?:src|href)="([^"]+)"/g)) {
    if (url.startsWith('#')) assert.ok(ids.includes(url.slice(1)), url)
    if (url.startsWith('sop/') || url.startsWith('/images/')) assert.ok(existsSync(guide(url.replace(/^\//, ''))), url)
  }
  const chapters = [...html.matchAll(/<h2 id="([^"]+)"/g)].map(match => match[1])
  assert.deepEqual(chapters, ['intro', 'effects', 'lesson', 'errors'])
  assert.match(readFileSync(new URL('../src/views/Login.vue', import.meta.url), 'utf8'), /href="\/sop\.html"/)
})

test('each numbered instruction highlights a region inside its own WebP screenshot', () => {
  const figures = [...html.matchAll(/<figure>([\s\S]*?)<\/figure>/g)].filter(match => match[1].includes('data-box'))
  assert.ok(figures.length >= 10)
  for (const [, figure] of figures) {
    const [, file, width, height] = figure.match(/<img src="([^"]+)"[^>]*width="(\d+)" height="(\d+)"/)
    const bytes = readFileSync(guide(file))
    assert.equal(bytes.toString('ascii', 8, 12), 'WEBP', file)
    for (const [, box] of figure.matchAll(/data-box="([^"]+)"/g)) {
      const [x, y, w, h] = box.split(' ').map(Number)
      assert.ok(x >= 0 && y >= 0 && w > 0 && h > 0 && x + w <= width && y + h <= height, file + ' ' + box)
    }
  }
})
