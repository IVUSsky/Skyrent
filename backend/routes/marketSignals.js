// /api/market-signals — „Индекс за решения" (само админ на Sky Capital, org 1).
//
//   GET    /                      сигналите, индексът, данните за графиките, кредитите
//   POST   /refresh               свали сега от ECB / Евростат и сравни (известие при промяна)
//   POST   /manual                ръчна стойност {series, period, value, extra?}
//   DELETE /manual/:series/:period  изтрий ръчно въведена стойност
//   GET    /report.html           отчет с таблица, извод и 3 графики
const express = require('express');
const ms = require('../lib/marketSignals');
const store = require('../lib/marketSignals/store');
const { buildReportHtml } = require('../lib/marketSignals/report');

module.exports = function (db, { fetchImpl, send } = {}) {
  const router = express.Router();

  router.use((req, res, next) => {
    if (req.user?.role !== 'admin') return res.status(403).json({ error: 'Само за администратори' });
    if (Number(req.user?.organization_id ?? db.orgId) !== 1) return res.status(403).json({ error: 'Само за Sky Capital' });
    next();
  });

  const safe = (fn) => async (req, res) => {
    try { await fn(req, res); } catch (e) { res.status(500).json({ error: e.message }); }
  };

  router.get('/', safe((req, res) => { res.json(ms.evaluate(db)); }));

  let running = null;
  router.post('/refresh', safe(async (req, res) => {
    running = running || (async () => {
      const fetch = await ms.refresh(db, { fetchImpl });
      const notified = await ms.checkAndNotify(db, send ? { send } : {});
      return { fetch, notified };
    })().finally(() => { running = null; });
    const out = await running;
    res.json({ ...out, ...ms.evaluate(db) });
  }));

  router.post('/manual', express.json(), safe(async (req, res) => {
    const err = store.validateManual(req.body || {});
    if (err) return res.status(400).json({ error: err });
    const saved = store.upsertManual(db, req.body);
    const notified = await ms.checkAndNotify(db, send ? { send } : {});
    res.json({ saved, notified, ...ms.evaluate(db) });
  }));

  // Изтриването също сменя цветовете → сравнява и известява като записа,
  // иначе запомненото състояние остава старо.
  router.delete('/manual/:series/:period', safe(async (req, res) => {
    const n = store.deleteManual(db, req.params.series, req.params.period);
    if (!n) return res.status(404).json({ error: 'Няма такава ръчна стойност' });
    const notified = await ms.checkAndNotify(db, send ? { send } : {});
    res.json({ deleted: n, notified, ...ms.evaluate(db) });
  }));

  router.get('/report.html', safe((req, res) => {
    const date = new Date().toISOString().slice(0, 10);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    if (req.query.download) res.setHeader('Content-Disposition', `attachment; filename="market_signals_${date}.html"`);
    res.send(buildReportHtml(ms.evaluate(db), { date }));
  }));

  return router;
};
