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
    if (url.startsWith('sop/') || url.startsWith('/images/') || url.startsWith('/brand/')) {
      assert.ok(existsSync(guide(url.replace(/^\//, ''))), url)
    }
  }
  const chapters = [...html.matchAll(/<h2 id="([^"]+)"/g)].map(match => match[1])
  assert.deepEqual(chapters, ['intro', 'tools', 'project-work', 'start-here', 'effects', 'lesson', 'errors'])
  for (const anchor of ['library', 'episode-shot', 'board', 'omni', 'versions', 'enhance', 'members', 'viral', 'account']) {
    assert.ok(ids.includes(anchor), anchor)
  }
  assert.match(readFileSync(new URL('../src/views/Login.vue', import.meta.url), 'utf8'), /href="\/sop\.html"/)
})

test('the manual covers the toolbox, including tools with conditional availability', () => {
  const directory = readFileSync(new URL('../src/views/AITools.vue', import.meta.url), 'utf8')
  const tools = [...directory.matchAll(/to: '(\/ai-tools\/[^']+)'/g)]
  assert.ok(tools.length >= 10)
  const toolChapters = html.slice(html.indexOf('<h2 id="tools"'), html.indexOf('<h2 id="project-work"')).split('<h3 ')
  for (const [, path] of tools) {
    const section = toolChapters.find(item => item.includes(`href="${path}"`))
    assert.ok(section?.includes('data-box='), path)
  }
})

test('copy actions refer to distinct, filled examples with consistent shot timings', () => {
  const samples = [...html.matchAll(/data-copy="([^"]+)"/g)].map(match => match[1])
  assert.equal(new Set(samples).size, samples.length)
  for (const id of ['sample', 'camera-copy', 'walk-copy', 'board-copy', 'brief-copy', 'writing-copy', 'image-copy', 'audio-copy', 'relay-copy']) {
    assert.ok(samples.includes(id), id)
  }
  for (const id of samples) {
    const start = html.indexOf(`<p id="${id}">`)
    assert.ok(start > 0, id)
    const text = html.slice(start, html.indexOf('</p>', start)).replace(/<[^>]+>/g, '')
    assert.ok(text.length > 50, id)
    if (id === 'camera-copy' || id === 'walk-copy') {
      assert.match(text, /5 秒，16:9/)
      assert.ok(text.length >= 120)
    }
  }
})

test('each numbered instruction highlights a region inside its own WebP screenshot', () => {
  const figures = [...html.matchAll(/<figure>([\s\S]*?)<\/figure>/g)].filter(match => match[1].includes('data-box'))
  assert.ok(figures.length >= 34)
  let arrows = 0
  for (const [, figure] of figures) {
    const [, file, width, height] = figure.match(/<img src="([^"]+)"[^>]*width="(\d+)" height="(\d+)"/)
    const bytes = readFileSync(guide(file))
    assert.equal(bytes.toString('ascii', 8, 12), 'WEBP', file)
    // In a lossy VP8 frame, the lower 14 bits encode the pixel dimensions.
    if (bytes.toString('ascii', 12, 16) === 'VP8 ') {
      assert.equal(bytes.readUInt16LE(26) & 0x3fff, Number(width), file)
      assert.equal(bytes.readUInt16LE(28) & 0x3fff, Number(height), file)
    }
    for (const [, box, attrs] of figure.matchAll(/data-box="([^"]+)"([^>]*)>/g)) {
      assert.match(attrs, /data-label="[^"]{2,10}"/, file)
      assert.match(box, /^\d+ \d+ \d+ \d+ [lrtb]$/, file)
      const [x, y, w, h] = box.split(' ').map(Number)
      assert.ok(x >= 0 && y >= 0 && w > 0 && h > 0 && x + w <= width && y + h <= height, file + ' ' + box)
    }
    for (const [, route] of figure.matchAll(/data-arrow="([^"]+)"/g)) {
      const points = route.split(' ').map(Number)
      assert.equal(points.length, 6)
      assert.ok(points.every((n, i) => n >= 0 && n <= (i % 2 ? 800 * height / width : 800)), file)
      arrows++
    }
  }
  assert.ok(arrows >= 25)
})
