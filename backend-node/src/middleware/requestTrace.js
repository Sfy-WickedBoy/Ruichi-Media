'use strict';

const { randomUUID } = require('node:crypto');

function routeGroup(path) {
  if (path === '/health' || path === '/ready') return path;
  if (path.startsWith('/static/')) return '/static/*';
  if (path.startsWith('/assets/')) return '/assets/*';
  const group = /^\/api\/v1\/[a-z][a-z0-9-]{0,48}(?=\/|$)/.exec(path);
  return group?.[0] || '/page';
}

module.exports = function requestTrace(log) {
  return (req, res, next) => {
    const incoming = req.get('x-request-id');
    const id = /^[a-zA-Z0-9_-]{8,128}$/.test(incoming || '') ? incoming : randomUUID();
    const start = process.hrtime.bigint();
    const path = routeGroup(req.path);
    req.tracePath = path;
    req.requestId = id;
    res.setHeader('X-Request-ID', id);
    const report = interrupted => {
      const operation = req.get('x-client-operation');
      const data = {
        request_id: id, method: req.method, path,
        ...(typeof req.route?.path === 'string' ? { route: req.route.path } : {}),
        status_code: interrupted && !res.headersSent ? null : res.statusCode,
        duration_ms: Math.round(Number(process.hrtime.bigint() - start) / 1e4) / 100,
        ...(req.auth?.id ? { user_id: Number(req.auth.id) } : {}),
        ...(res.locals.authErrorCode ? { auth_error_code: res.locals.authErrorCode } : {}),
        ...(/^[a-zA-Z0-9_-]{12,96}$/.test(operation || '') ? { operation_id: operation } : {}),
        ...(req.get('x-read-retry') === '1' ? { read_retry: true } : {}),
      };
      if (interrupted) log.warn('HTTP connection interrupted', data);
      else log.info('HTTP request completed', data);
    };
    res.once('finish', () => report(false));
    res.once('close', () => { if (!res.writableFinished) report(true); });
    next();
  };
};
