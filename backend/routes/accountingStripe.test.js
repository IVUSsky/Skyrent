// /api/accounting/stripe* — изгледът и обновяването (Stripe е двойник).
const Database = require('better-sqlite3');
const express = require('express');
const http = require('http');
const makeRouter = require('./accounting');
const { ensureStripeTables } = require('../lib/stripeSync');

let db, server, base, user, stripe;

const fake = {
  balanceTransactions: { list: async (p) => ({ has_more: false, data: p.payout ? [TX] : [TX] }) },
  payouts: { list: async () => ({ has_more: false, data: [PO] }) },
  balance: { retrieve: async () => ({ available: [{ amount: 0, currency: 'eur' }], pending: [] }) },
};
const TX = { id: 'txn_1', type: 'charge', amount: 50000, fee: 765, net: 49235, currency: 'eur',
  created: Date.parse('2026-12-02T10:00:00Z') / 1000, available_on: Date.parse('2026-12-04T00:00:00Z') / 1000,
  status: 'available', source: { id: 'ch_1', payment_intent: 'pi_1', billing_details: { email: 'a@b.bg' } } };
const PO = { id: 'po_1', amount: 49235, currency: 'eur', created: Date.parse('2026-12-05T03:00:00Z') / 1000,
  arrival_date: Date.parse('2026-12-06T00:00:00Z') / 1000, status: 'paid', automatic: true };

beforeEach(async () => {
  user = { role: 'accountant', organization_id: 1 };
  stripe = fake;
  db = new Database(':memory:');
  db.exec(`
    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE properties (id INTEGER PRIMARY KEY, адрес TEXT);
    CREATE TABLE rent_invoices (id INTEGER PRIMARY KEY, invoice_number TEXT, product TEXT, month TEXT, total REAL,
      paid_at TEXT, recipient_name TEXT, tenant_name TEXT, property_id INTEGER);
    CREATE TABLE stripe_payments (id INTEGER PRIMARY KEY, invoice_id INTEGER, session_id TEXT, payment_intent_id TEXT);
    CREATE TABLE internet_accounts (id INTEGER PRIMARY KEY, property_id INTEGER);
    CREATE TABLE internet_purchases (id INTEGER PRIMARY KEY, account_id INTEGER, plan_name TEXT, invoice_id INTEGER,
      stripe_payment_intent_id TEXT);
    INSERT INTO properties VALUES (1, 'ап. 1');
    INSERT INTO rent_invoices VALUES (10, '2000000001', 'наем', '2026-12', 500, NULL, 'Наемател', 'Наемател', 1);
    INSERT INTO stripe_payments VALUES (1, 10, 'cs_1', 'pi_1');
  `);
  ensureStripeTables(db);
  const app = express();
  app.use((req, _res, next) => { req.user = user; next(); });
  app.use('/api/accounting', makeRouter(db, { getStripe: () => stripe }));
  server = http.createServer(app);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
afterEach(async () => { await new Promise(r => server.close(r)); db.close(); });

const DEC = 'from=2026-12-01&to=2026-12-31';
async function csv(r) {
  const buf = Buffer.from(await r.arrayBuffer());
  expect([...buf.subarray(0, 3)]).toEqual([0xEF, 0xBB, 0xBF]);
  return buf.subarray(3).toString('utf8').split('\n');
}

test('обнови → плащането се вижда с фактурата и превода', async () => {
  const s = await fetch(`${base}/api/accounting/stripe/sync`, { method: 'POST' });
  expect(s.status).toBe(200);
  expect((await s.json()).ok).toBe(true);

  const j = await (await fetch(`${base}/api/accounting/stripe?${DEC}`)).json();
  expect(j).toMatchObject({ available: true, configured: true });
  expect(j.status.ok).toBe(true);
  expect(j.payments).toHaveLength(1);
  expect(j.payments[0]).toMatchObject({ what: 'Наем', invoice_number: '2000000001', gross: 500, fee: 7.65, net: 492.35,
    payout_id: 'po_1', payout_arrival: '2026-12-06' });
  expect(j.payouts[0]).toMatchObject({ id: 'po_1', amount: 492.35, reconciled: true });
});

test('CSV: плащания и състав на преводите', async () => {
  await fetch(`${base}/api/accounting/stripe/sync`, { method: 'POST' });
  const a = await csv(await fetch(`${base}/api/accounting/stripe.csv?${DEC}`));
  expect(a[0]).toMatch(/^"Дата","Вид","Бруто","Такса","Нето"/);
  expect(a[1]).toBe('"02.12.2026","Наем","500,00","7,65","492,35","EUR","2000000001","Наемател","ап. 1","a@b.bg","po_1","06.12.2026","","txn_1"');
  const b = await csv(await fetch(`${base}/api/accounting/stripe-payouts.csv?${DEC}`));
  expect(b[1]).toMatch(/^"po_1","06.12.2026","492,35","EUR","02.12.2026","Наем","500,00","7,65","492,35","2000000001"/);
});

test('без ключ за Stripe: изгледът работи, обновяването казва защо не може', async () => {
  stripe = null;
  expect((await (await fetch(`${base}/api/accounting/stripe?${DEC}`)).json()).configured).toBe(false);
  const r = await fetch(`${base}/api/accounting/stripe/sync`, { method: 'POST' });
  expect(r.status).toBe(503);
});

test('друга организация не вижда Stripe на централния акаунт', async () => {
  await fetch(`${base}/api/accounting/stripe/sync`, { method: 'POST' });
  user = { role: 'admin', organization_id: 5 };
  const j = await (await fetch(`${base}/api/accounting/stripe?${DEC}`)).json();
  expect(j).toMatchObject({ available: false, payments: [], payouts: [] });
  expect((await fetch(`${base}/api/accounting/stripe/sync`, { method: 'POST' })).status).toBe(400);
  expect((await csv(await fetch(`${base}/api/accounting/stripe.csv?${DEC}`)))).toHaveLength(1);
});

test('наемател — 403', async () => {
  user = { role: 'tenant', organization_id: 1 };
  expect((await fetch(`${base}/api/accounting/stripe?${DEC}`)).status).toBe(403);
  expect((await fetch(`${base}/api/accounting/stripe/sync`, { method: 'POST' })).status).toBe(403);
});
