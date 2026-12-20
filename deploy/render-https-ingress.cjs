'use strict';

// Render only. The operator supplies existing paths INSIDE the ingress container
// and runs the normal guarded ingress installer after checking the certificate.
const fs = require('node:fs');
const path = require('node:path');

function render(source, cert, key, redirect = false) {
  for (const file of [cert, key]) {
    if (!/^\/[a-zA-Z0-9_./-]+$/.test(file || '') || path.posix.normalize(file) !== file || file.endsWith('/')) {
      throw new Error('Expected an absolute certificate/key path in the nginx container');
    }
  }
  if (cert === key || source.split('    listen 80;').length !== 2) throw new Error('Check certificate paths and HTTP template');
  const tls = [
    ...(redirect ? [] : ['    listen 80;']),
    '    listen 443 ssl http2;',
    '    ssl_certificate ' + cert + ';',
    '    ssl_certificate_key ' + key + ';',
    '    ssl_protocols TLSv1.2 TLSv1.3;',
  ].join('\n');
  const redirectServer = redirect ? [
    '', 'server {', '    listen 80;', '    server_name drama.richbest.cn;',
    '    access_log /var/log/nginx/access.log richi_network;',
    '    add_header X-Request-ID $richi_request_id always;',
    '    location ~ ^/(health|ready)$ {',
    '        proxy_hide_header X-Request-ID;',
    '        proxy_set_header X-Request-ID $richi_request_id;',
    '        proxy_set_header Host $http_host;',
    '        proxy_pass http://minidrama-app:5679;',
    '    }',
    '    location / { return 308 https://drama.richbest.cn$request_uri; }', '}', '',
  ].join('\n') : '';
  return source.replace('    listen 80;', tls) + redirectServer;
}

if (require.main === module) {
  const [cert, key, flag] = process.argv.slice(2);
  if (flag && flag !== '--redirect') throw new Error('Only --redirect is supported');
  process.stdout.write(render(fs.readFileSync(path.join(__dirname, 'nginx-drama-richbest.conf'), 'utf8'), cert, key, !!flag));
}
module.exports = { render };
