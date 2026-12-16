const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { fork } = require('node:child_process');
const { once } = require('node:events');
const http = require('node:http');
const Database = require('better-sqlite3');

const runtime = 'assets/runtime-core.esm-bundler-DNLNut6i.js';
const style = 'assets/index-POT2GCq7.css';
const routeChunk = 'assets/FilmCreate-Tm8_z-Y1.js';
const immutable = 'public, max-age=31536000, immutable';

async function checkAssetCaching(base, previousEtag) {
  for (const file of [runtime, style, routeChunk]) {
    const result = await fetch(`${base}/${file}?v=2`);
    assert.equal(result.status, 200, file);
    assert.equal(result.headers.get('cache-control'), immutable, file);
    assert.equal(await result.text(), file);
  }
  // Node fetch would otherwise add no-cache, forcing a full 200 in Express.
  const cached = await fetch(`${base}/${runtime}`, {
    headers: { 'If-None-Match': previousEtag, 'Cache-Control': 'max-age=0' },
  });
  assert.equal(cached.status, 304);
  assert.equal(cached.headers.get('cache-control'), immutable);
  for (const url of ['/', '/index.html', '/film/42?episode=7', '/assets/config.js', '/assets/site-settings.js', '/assets/photo-AbCd1234.png']) {
    const result = await fetch(base + url, { method: 'HEAD' });
    assert.equal(result.status, 200, url);
    assert.equal(result.headers.get('cache-control'), 'public, max-age=0', url);
  }
  const missing = await fetch(base + '/assets/removed-AbCd1234.js');
  assert.equal(missing.status, 404);
  assert.equal(missing.headers.get('cache-control'), 'no-store');
}

test('application serves SPA routes and preserves cookie sessions and projects after a process restart', { timeout: 30000 }, async () => {
  let received, closed;
  const upstreamReceived = new Promise(resolve => { received = resolve; });
  const upstreamClosed = new Promise(resolve => { closed = resolve; });
  const upstream = http.createServer((req, res) => {
    if (req.url.endsWith('/cancel.mp4')) {
      res.once('close', closed);
      received();
      return;
    }
    res.writeHead(206, { 'Content-Type': 'video/mp4', 'Content-Range': 'bytes 2-5/10', 'Content-Length': '4' });
    res.end('2345');
  });
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'minidrama-app-http-'));
  // Development worktrees and some release directories have a dot-prefixed
  // parent. Only the requested relative path should be subject to dotfile checks.
  const web = path.join(root, '.workspace', 'web');
  fs.mkdirSync(path.join(web, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(web, 'assets', '.hidden'), 'not public');
  fs.writeFileSync(path.join(web, 'index.html'), '<!doctype html><title>SPA fixture</title>');
  fs.mkdirSync(path.join(web, 'assets'), { recursive: true });
  for (const file of [runtime, style, routeChunk, 'assets/config.js', 'assets/site-settings.js', 'assets/photo-AbCd1234.png']) {
    fs.writeFileSync(path.join(web, file), file);
  }
  fs.writeFileSync(path.join(root, 'empty.env'), '');
  fs.writeFileSync(path.join(root, 'config.yaml'), JSON.stringify({
    app: { name: 'HTTP fixture', language: 'zh' }, server: {},
    database: { type: 'sqlite', path: path.join(root, 'fixture.db') },
    storage: { type: 'oss', local_path: path.join(root, 'storage'), oss: {
      endpoint: `http://127.0.0.1:${upstream.address().port}`, bucket: 'fixture', force_path_style: true,
      access_key_id: 'fixture', access_key_secret: 'fixture', auto_archive_enabled: false,
    } },
    payments: { enabled: false }, image_proxy: { use_for_video: false },
  }));
  let child;
  let base;
  async function start() {
    child = fork(path.join(__dirname, 'helpers/appHttpProcess.js'), [], {
      cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      env: {
        PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
        NODE_ENV: 'test', MINIDRAMA_PROFILE: 'dev', MINIDRAMA_ENV_FILE: path.join(root, 'empty.env'),
        CFG_STORAGE__TYPE: 'oss',
        WEB_DIST_PATH: web, INITIAL_ADMIN_USERNAME: 'http-fixture', INITIAL_ADMIN_PASSWORD: 'fixture-password',
      },
    });
    let output = '';
    child.stdout.on('data', chunk => { output += chunk; });
    child.stderr.on('data', chunk => { output += chunk; });
    const message = await Promise.race([
      once(child, 'message').then(([value]) => value),
      once(child, 'exit').then(([code]) => { throw new Error(`Application exited ${code}: ${output}`); }),
    ]);
    base = `http://127.0.0.1:${message.port}`;
  }
  async function stop() {
    if (!child || child.exitCode !== null) return;
    const exited = once(child, 'exit');
    child.kill();
    await exited;
  }
  try {
    await start();
    for (const route of ['/', '/login', '/index.html', '/film/42/canvas?episode=7', '/drama/42?tab=results', '/dramas/42/canvas']) {
      const result = await fetch(base + route);
      assert.equal(result.status, 200, route);
      assert.match(await result.text(), /SPA fixture/);
    }
    assert.equal((await fetch(base + '/assets/.hidden')).status, 404);
    const missingAsset = await fetch(base + '/assets/removed-route-chunk.js');
    assert.equal(missingAsset.status, 404);
    assert.equal(missingAsset.headers.get('cache-control'), 'no-store');
    const previous = await fetch(`${base}/${runtime}`);
    assert.equal(previous.headers.get('cache-control'), 'public, max-age=0', 'legacy build without a manifest');
    assert.equal(await previous.text(), runtime);
    assert.equal((await fetch(base + '/api/v1/nonexistent')).status, 401);
    assert.equal((await fetch(base + '/ready')).status, 200);
    assert.equal((await fetch(base + '/api/v1/dramas')).status, 401);
    assert.equal((await fetch(base + '/api/v1/dramas?view=summary')).status, 401);
    const login = await fetch(base + '/api/v1/auth/login', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'http-fixture', password: 'fixture-password' }),
    });
    assert.equal(login.status, 200);
    const cookie = login.headers.get('set-cookie').split(';')[0];
    assert.equal((await fetch(base + '/api/v1/nonexistent', { headers: { cookie } })).status, 404);
    const created = await fetch(base + '/api/v1/dramas', {
      method: 'POST', headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ title: '升级前保存的项目', description: '描'.repeat(640), style: 'cinematic' }),
    });
    assert.equal(created.status, 201);
    const project = (await created.json()).data;
    const legacyScript = '历史剧本文字'.repeat(5000);
    const db = new Database(path.join(root, 'fixture.db'));
    try {
      const insertEpisode = db.prepare('INSERT INTO episodes (drama_id, episode_number, script_content, deleted_at) VALUES (?, ?, ?, ?)');
      const episode = insertEpisode.run(project.id, 10, legacyScript, null).lastInsertRowid;
      const otherEpisode = insertEpisode.run(project.id, 11, null, null).lastInsertRowid;
      const deletedEpisode = insertEpisode.run(project.id, 12, null, new Date().toISOString()).lastInsertRowid;
      const insertShot = db.prepare('INSERT INTO storyboards (episode_id, storyboard_number, deleted_at) VALUES (?, ?, ?)');
      insertShot.run(episode, 1, null);
      insertShot.run(episode, 1, null);
      insertShot.run(episode, 0, null);
      insertShot.run(episode, 0, null);
      insertShot.run(episode, 2, new Date().toISOString());
      insertShot.run(otherEpisode, 1, null);
      insertShot.run(deletedEpisode, 1, null);
    } finally {
      db.close();
    }
    const readProjectLists = async () => {
      const fullResponse = await fetch(base + '/api/v1/dramas?page_size=1', { headers: { cookie } });
      const summaryResponse = await fetch(base + '/api/v1/dramas?page_size=1&view=summary', { headers: { cookie } });
      assert.equal(fullResponse.status, 200);
      assert.equal(summaryResponse.status, 200);
      const fullJson = await fullResponse.text();
      const summaryJson = await summaryResponse.text();
      const full = JSON.parse(fullJson).data;
      const summary = JSON.parse(summaryJson).data;
      const [fullItem] = full.items;
      const [summaryItem] = summary.items;
      assert.equal(fullItem.id, project.id);
      assert.equal(fullItem.episodes.find(row => row.episode_number === 10).script_content, legacyScript);
      assert.equal(summaryItem.id, project.id);
      assert.deepEqual(summary.pagination, full.pagination);
      assert.deepEqual(summaryItem.permissions, fullItem.permissions);
      assert.equal(summaryItem.episode_count, fullItem.episodes.length);
      assert.equal(summaryItem.storyboard_count, 4);
      assert.equal(summaryItem.description, '描'.repeat(280));
      assert.equal(Object.hasOwn(summaryItem, 'episodes'), false);
      assert.equal(Object.hasOwn(summaryItem, 'members'), false);
      assert.ok(Buffer.byteLength(summaryJson) < Buffer.byteLength(fullJson) / 10);
    };
    await readProjectLists();
    for (const name of ['cancel.mp4', 'cold.mp4', 'local.mp4']) {
      const asset = await fetch(base + '/api/v1/assets', {
        method: 'POST', headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ drama_id: project.id, name, type: 'video', local_path: name }),
      });
      assert.equal(asset.status, 201);
    }
    fs.writeFileSync(path.join(root, 'storage/local.mp4'), '0123456789');
    const cancelled = http.get(base + '/static/cancel.mp4', { headers: { cookie } });
    cancelled.on('error', () => {});
    await upstreamReceived;
    cancelled.destroy();
    await upstreamClosed;
    assert.equal((await fetch(base + '/ready')).status, 200, 'request cancellation must not terminate the application process');
    const readMedia = async () => {
      for (const name of ['cold.mp4', 'local.mp4']) {
        const media = await fetch(base + '/static/' + name, { headers: { cookie, Range: 'bytes=2-5' } });
        assert.equal(media.status, 206);
        assert.match(media.headers.get('cache-control'), /^private,/);
        assert.equal(await media.text(), '2345');
      }
    };
    await readMedia();
    const before = await fetch(base + `/api/v1/dramas/${project.id}`, { headers: { cookie } });
    assert.equal(before.status, 200);
    const saved = (await before.json()).data;
    await stop();
    // Simulate an upgrade with an unchanged runtime already in the browser cache.
    fs.mkdirSync(path.join(web, '.vite'));
    fs.writeFileSync(path.join(web, '.vite/manifest.json'), JSON.stringify({
      'index.html': { file: runtime, css: [style] },
      'src/views/FilmCreate.vue': { file: routeChunk, isDynamicEntry: true },
      config: { file: 'assets/config.js' },
      photo: { file: 'assets/photo-AbCd1234.png' },
      removed: { file: 'assets/removed-AbCd1234.js' },
    }));
    await start();
    const deepLink = await fetch(base + `/film/${project.id}?episode=2&stage=storyboard`, { headers: { cookie } });
    assert.equal(deepLink.status, 200);
    assert.match(await deepLink.text(), /SPA fixture/);
    const restored = await fetch(base + `/api/v1/dramas/${project.id}`, { headers: { cookie } });
    assert.equal(restored.status, 200, 'existing cookie remains valid after restart');
    await checkAssetCaching(base, previous.headers.get('etag'));
    assert.deepEqual((await restored.json()).data, saved);
    await readProjectLists();
    await readMedia();
  } finally {
    await stop();
    upstream.closeAllConnections();
    await new Promise(resolve => upstream.close(resolve));
    fs.rmSync(root, { recursive: true, force: true });
  }
});
