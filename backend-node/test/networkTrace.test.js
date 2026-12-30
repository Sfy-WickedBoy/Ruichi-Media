'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const http = require('node:http');
const express = require('express');
const requestTrace = require('../src/middleware/requestTrace');
const { render, renderGateway } = require('../../deploy/render-https-ingress.cjs');
const fs = require('node:fs');
const path = require('node:path');

test('trace correlates retries and disconnects without logging URLs, headers, private paths or request bodies', { timeout: 10000 }, async t => {
  const app = express();
  const logs = [];
  const disconnected = Promise.withResolvers();
  app.use(requestTrace({
    info: (message, data) => logs.push(data),
    warn: (message, data) => { logs.push(data); disconnected.resolve(data); },
  }));
  app.use(express.json());
  app.post('/api/v1/dramas/:id', (req, res) => res.json({ ok: true }));
  app.get('/static/:name', (req, res) => res.write('partial'));
  app.use((_req, res) => res.sendStatus(404));
  const server = app.listen(0, '127.0.0.1');
  t.after(() => { server.closeAllConnections(); server.close(); });
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  const r = await fetch(base + '/api/v1/dramas/private-id?text=secret', {
    method: 'POST', body: JSON.stringify({prompt:'private-prompt'}),
    headers: { 'Content-Type': 'application/json', 'X-Request-ID':'trace_12345', 'X-Client-Operation':'operation_12345',
      'X-Read-Retry': '1', 'X-LMD-Session':'secret-token', Cookie:'secret-cookie' },
  });
  await r.text();
  assert.equal(r.headers.get('x-request-id'), 'trace_12345');
  assert.equal(logs[0].request_id, 'trace_12345');
  assert.equal(logs[0].operation_id, 'operation_12345');
  assert.equal(logs[0].status_code, 200);
  assert.equal(logs[0].read_retry, true);
  assert.equal(logs[0].route, '/api/v1/dramas/:id');
  assert.ok(logs[0].duration_ms >= 0);
  const invalid = await fetch(base + '/private-link?secret', { headers:{ 'X-Request-ID':'bad id!' } });
  await invalid.text();
  assert.match(invalid.headers.get('x-request-id'), /^[\w-]{36}$/);
  assert.equal(logs[1].path, '/page');
  const req = http.get(base + '/static/private-name.mp4?signature=secret', res => res.once('data', () => res.destroy()));
  req.on('error', () => {});
  const interrupted = await disconnected.promise;
  assert.equal(interrupted.path, '/static/*');
  assert.equal(logs.length, 3);
  assert.doesNotMatch(JSON.stringify(logs), /private|signature|secret|bad id/);
});

test('ingress keeps HTTP available by default and only redirects with explicit TLS options', () => {
  const source = fs.readFileSync(path.join(__dirname, '../../deploy/nginx-drama-richbest.conf'), 'utf8');
  const options = [source, '/etc/certs/fullchain.pem', '/etc/certs/key.pem'];
  const dual = render(...options);
  assert.doesNotMatch(source, /listen 443|return 308/);
  assert.match(dual, /listen 80;\s+listen 443 ssl http2;/);
  assert.doesNotMatch(dual, /return 308|\$request_uri|\$http_cookie|\$args\b/);
  assert.match(dual, /proxy_next_upstream off;/);
  assert.match(dual, /upstream_header_time/);
  const redirect = render(...options, true);
  assert.match(redirect, /return 308 https:\/\/drama\.richbest\.cn\$request_uri/);
  assert.match(redirect, /location ~ \^\/\(health\|ready\)\$/);
  assert.throws(() => render(source, '/etc/../file', '/key'));
  assert.throws(() => render(source, '/cert; return 502', '/key'));
});

test('separate TLS gateway keeps the HTTP site, request IDs, streaming and upload authorization intact', () => {
  const source = fs.readFileSync(path.join(__dirname, '../../deploy/nginx-drama-richbest.conf'), 'utf8');
  const tls = renderGateway(source);
  assert.equal(renderGateway(source.replace(/\r?\n/g, '\r\n')), tls);
  assert.match(source, /location \^~ \/\.well-known\/acme-challenge\/ \{[\s\S]*?root \/var\/www\/minidrama-acme;[\s\S]*?try_files \$uri =404;/);
  assert.doesNotMatch(source, /listen 443|http2 on|return 308/);
  assert.doesNotMatch(tls, /listen 80|default_server|return 308|api\.richbest\.cn|minidrama-app:5679/);
  assert.equal(tls.match(/server_name drama\.richbest\.cn;/g).length, 1);
  assert.equal(tls.match(/listen 443 ssl;/g).length, 1);
  assert.match(tls, /http2 on;/);
  for (const file of ['fullchain.pem', 'privkey.pem']) assert.ok(tls.includes('/etc/letsencrypt/live/drama.richbest.cn/' + file + ';'));
  assert.equal(tls.match(/proxy_pass http:\/\/host\.docker\.internal:10588/g).length, source.match(/proxy_pass http:/g).length);
  assert.match(tls, /location = \/internal-upscale-upload-auth \{[^}]*proxy_set_header X-Forwarded-Proto \$scheme;/);
  assert.match(tls, /location \/api\/ \{[^}]*proxy_set_header Upgrade \$http_upgrade;[^}]*proxy_set_header X-Forwarded-Proto \$scheme;/);
  assert.match(tls, /location \^~ \/api\/v1\/media\/upload-sessions\/ \{[^}]*client_max_body_size 3m;/);
  assert.match(tls, /proxy_next_upstream off;/);
  assert.throws(() => renderGateway(source.replace('server_name drama.richbest.cn;', 'server_name other.invalid;')));
});

test('100 MB import allowance stays scoped to the upload endpoints on both gateways and previews', () => {
  const read = name => fs.readFileSync(path.join(__dirname, '../../deploy', name), 'utf8');
  const http = read('nginx-drama-richbest.conf');
  const preview = read('nginx-preview-vhost.conf');
  for (const conf of [http, renderGateway(http), preview]) {
    const rule = /location ~ (\S+) \{\s+client_max_body_size 102m;/.exec(conf);
    assert.ok(rule);
    const matches = new RegExp(rule[1]);
    assert.match('/api/v1/upload/image', matches);
    assert.match('/api/v1/characters/23/upload-image', matches);
    assert.doesNotMatch('/api/v1/videos', matches);
    assert.doesNotMatch('/api/v1/media/upload-sessions/42', matches);
    assert.match(conf, /client_max_body_size 32m;/);
    if (conf === preview) assert.match('/api/v1/media/upload', matches);
    else assert.match(conf, /location = \/api\/v1\/media\/upload \{\s+client_max_body_size 2100m;/);
  }
});
