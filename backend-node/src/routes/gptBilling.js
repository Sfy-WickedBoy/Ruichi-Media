'use strict';

const { Readable } = require('node:stream');
const { Router } = require('express');
const response = require('../response');
const gpt = require('../services/gptBillingService');
const reports = require('../services/gptReportService');

function handle(action) {
  return (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      response.success(res, action(req));
    } catch (err) {
      response.badRequest(res, err.message);
    }
  };
}
function personal(db) {
  return handle(req => reports.details(db, req.query, { self: req.auth.id }));
}
function admin(db, cfg) {
  const r = Router();
  r.get(
    '/',
    handle(req => reports.overview(db, req.query))
  );
  r.get(
    '/usage',
    handle(req => reports.details(db, req.query))
  );
  r.post(
    '/trials',
    handle(req => {
      if (require('../services/aiConfigService').getVendorLockStatus(cfg).enabled)
        throw new Error('厂商锁定模式不允许调整试用连接');
      return require('../services/gptTrialService').stage(db, req.auth.id, req.body || {});
    })
  );
  r.post(
    '/allowances',
    handle(req => gpt.setAllowances(db, req.auth.id, req.body || {}))
  );
  r.put(
    '/rate',
    handle(req => reports.setRate(db, req.auth.id, req.body || {}))
  );
  r.post(
    '/payments',
    handle(req => reports.confirmPayments(db, req.auth.id, req.body || {}))
  );
  r.get('/usage.csv', (req, res) => {
    try {
      const { period, output } = reports.csv(db, req.query);
      res.set({
        'Content-Type': 'text/csv; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Disposition': `attachment; filename="gpt-${period}.csv"`,
      });
      const stream = Readable.from(output);
      stream.on('error', err => res.destroy(err));
      res.on('close', () => stream.destroy());
      stream.pipe(res);
    } catch (err) {
      response.badRequest(res, err.message);
    }
  });
  return r;
}
module.exports = { admin, personal };
