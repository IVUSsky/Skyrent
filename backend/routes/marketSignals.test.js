// /api/market-signals — достъп, ръчни стойности, отчет. Мрежата и имейлът са двойници.
const Database = require('better-sqlite3');
const express = require('express');
const http = require('http');
const makeRouter = require('./marketSignals');
const { ensureMarketTables } = require('../lib/marketSignals/store');

let db, server, base, user, sent;

beforeEach(async () => {
  user = { role: 'admin', organization_id: 1 };
  sent = [];
  db = new Database(':memory:');
  db.exec(`CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE users (id INTEGER PRIMARY KEY, role TEXT, email TEXT);
    CREATE TABLE notifications (id INTEGER PRIMARY KEY, recipient_type TEXT, recipient_user_id INTEGER, kind TEXT,
      title TEXT, body TEXT, link TEXT, ref_type TEXT, ref_id INTEGER);`);
  ensureMarketTables(db);
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.user = user; next(); });
  const fetchImpl = async () => ({ ok: false, status: 503 });  // без мрежа
  app.use('/api/market-signals', makeRouter(db, { fetchImpl, send: async (_d, s) => { sent.push(s); return 1; } }));
  server = http.createServer(app);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
afterEach(async () => { await new Promise(r => server.close(r)); db.close(); });

const post = (p, body) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });

test('админ на Sky Capital вижда индекса и данните за графиките', async () => {
  const j = await (await fetch(`${base}/api/market-signals`)).json();
  expect(j.index.regime).toBe('normal');
  expect(j.signals.euribor_6m.color).toBe('amber');
  expect(j.series.euribor_6m.length).toBe(17);
  expect(j.thresholds.euribor_6m).toEqual({ amber: 3, red: 3.5 });
  expect(j.loans[0].missing).toContain('надбавка (margin)');
});

test('други роли и други организации — 403', async () => {
  for (const u of [{ role: 'broker', organization_id: 1 }, { role: 'accountant', organization_id: 1 }, { role: 'tenant', organization_id: 1 }, { role: 'admin', organization_id: 4 }]) {
    user = u;
    expect((await fetch(`${base}/api/market-signals`)).status).toBe(403);
  }
});

test('ръчна стойност сменя цвета и известява веднъж; изтриването я маха', async () => {
  await fetch(`${base}/api/market-signals`);                     // нищо не помни още
  await post('/api/market-signals/refresh');                      // сваля (неуспешно) и запомня състоянието
  const r = await post('/api/market-signals/manual', { series: 'euribor_6m', period: '2026-12-11', value: 3.6 });
  expect(r.status).toBe(200);
  const j = await r.json();
  expect(j.signals.euribor_6m).toMatchObject({ value: 3.6, color: 'red', source: 'manual' });
  expect(j.notified.reasons).toEqual(['EURIBOR 6M: 🟡 жълто → 🔴 червено']);
  expect(sent).toHaveLength(1);
  expect(j.index.regime).toBe('caution');

  const d = await (await fetch(`${base}/api/market-signals/manual/euribor_6m/2026-12-11`, { method: 'DELETE' })).json();
  expect(d.signals.euribor_6m.value).toBe(3.105);
  expect(d.notified.reasons).toEqual(['EURIBOR 6M: 🔴 червено → 🟡 жълто']);   // състоянието се връща
  expect(sent).toHaveLength(2);
  const again = await (await post('/api/market-signals/manual', { series: 'euribor_6m', period: '2026-12-11', value: 3.6 })).json();
  expect(again.notified.reasons).toEqual(['EURIBOR 6M: 🟡 жълто → 🔴 червено']);   // и пак известява
  await fetch(`${base}/api/market-signals/manual/euribor_6m/2026-12-11`, { method: 'DELETE' });
  expect((await fetch(`${base}/api/market-signals/manual/euribor_6m/2026-12-10`, { method: 'DELETE' })).status).toBe(404); // началните не се трият
});

test('грешна ръчна стойност → 400', async () => {
  expect((await post('/api/market-signals/manual', { series: 'housing_loans', period: '2026/07', value: 1 })).status).toBe(400);
});

test('обновяване без мрежа: записва грешката, индексът остава', async () => {
  const j = await (await post('/api/market-signals/refresh')).json();
  expect(j.fetch.euribor).toMatchObject({ ok: false });
  expect(j.index.regime).toBe('normal');
});

test('отчетът е HTML с 3 графики', async () => {
  const r = await fetch(`${base}/api/market-signals/report.html?download=1`);
  expect(r.headers.get('content-type')).toMatch(/text\/html/);
  expect(r.headers.get('content-disposition')).toMatch(/market_signals_\d{4}-\d{2}-\d{2}\.html/);
  expect(((await r.text()).match(/<svg /g) || []).length).toBe(3);
});
