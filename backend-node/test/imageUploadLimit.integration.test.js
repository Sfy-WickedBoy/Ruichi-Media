const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { once } = require('node:events')
const sharp = require('sharp')
const express = require('express')
const Database = require('better-sqlite3')
const { runMigrationsAndEnsure } = require('../src/db/migrate')
const { setupRouter } = require('../src/routes')
const { resolveHttpErrorStatus } = require('../src/app')
const auth = require('../src/services/authService')
const { uploadTempDir } = require('../src/services/mediaAssetService')

test('100 MB image uploads preserve the original, reject one extra byte and survive restart', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'richidrama-image-limit-'))
  const storage = path.join(root, 'storage')
  const cfg = { storage: { type: 'local', local_path: storage }, payments: { enabled: false } }
  const log = { info() {}, warn() {}, error() {}, debug() {}, infow() {}, warnw() {}, errorw() {} }
  let db, server, base
  async function start() {
    db = new Database(path.join(root, 'test.sqlite'))
    runMigrationsAndEnsure(db)
    const app = express()
    app.use(express.json())
    app.use('/api/v1', setupRouter(cfg, db, log))
    app.use((err, req, res, next) => res.status(resolveHttpErrorStatus(err)).json({ code: err.code }))
    server = app.listen(0, '127.0.0.1')
    await once(server, 'listening')
    base = `http://127.0.0.1:${server.address().port}/api/v1`
  }
  async function stop() {
    if (server?.listening) await new Promise(resolve => server.close(resolve))
    if (db?.open) db.close()
  }
  t.after(async () => { await stop(); fs.rmSync(root, { recursive: true, force: true }) })
  await start()
  const user = { username: 'image-owner', password: 'fixture-only-123' }
  const owner = auth.createUser(db, user)
  const drama = db.prepare('INSERT INTO dramas (title,owner_user_id) VALUES (?,?)').run('图片测试', owner.id).lastInsertRowid
  const character = db.prepare('INSERT INTO characters (drama_id,name) VALUES (?,?)').run(drama, '角色').lastInsertRowid
  const login = await fetch(base + '/auth/login', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(user),
  })
  const headers = { 'x-lmd-session': (await login.json()).data.token }
  async function get(route) {
    const response = await fetch(base + route, { headers })
    assert.equal(response.status, 200)
    return (await response.json()).data
  }
  const { files } = await get('/upload-limits')
  assert.deepEqual([files.image.max_mb, files.audio.max_mb, files.video.max_mb], [100, 15, 2048])
  const file = path.join(root, '4k.png')
  await sharp({ create: { width: 3840, height: 2160, channels: 3, background: 'blue' } }).png().toFile(file)
  async function upload(route, status) {
    const body = new FormData()
    body.set('file', await fs.openAsBlob(file, { type: 'image/png' }), '4k.png')
    const res = await fetch(base + route, { method: 'POST', headers, body })
    const json = await res.json()
    assert.equal(res.status, status, JSON.stringify(json))
    assert.deepEqual(fs.readdirSync(uploadTempDir(storage)), [])
    return json.data || json
  }
  const legacy = (await upload('/media/upload', 201)).asset
  const max = 100 * 1024 ** 2
  // Zero padding after IEND keeps a decodable 4K PNG at the exact byte boundary.
  fs.truncateSync(file, max)
  const asset = (await upload('/media/upload', 201)).asset
  assert.deepEqual([asset.width, asset.height, asset.file_size], [3840, 2160, max])
  const routes = ['/upload/image', `/characters/${character}/upload-image`]
  for (const route of routes) {
    const image = await upload(route, 200)
    assert.equal(image.size, max)
    assert.equal(fs.statSync(path.join(storage, image.local_path)).size, max)
  }
  fs.truncateSync(file, max + 1)
  assert.match(JSON.stringify(await upload('/media/upload', 400)), /图片不能超过 100 MB/)
  for (const route of routes) assert.equal((await upload(route, 413)).code, 'LIMIT_FILE_SIZE')
  await stop()
  await start()
  for (const image of [legacy, asset]) {
    const saved = await get('/assets/' + image.id)
    assert.equal(saved.local_path, image.local_path)
    assert.equal(fs.statSync(path.join(storage, saved.local_path)).size, image.file_size)
  }
})
