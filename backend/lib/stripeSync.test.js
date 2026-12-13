// Огледалото на Stripe (lib/stripeSync.js) и изгледът върху него (lib/stripeLedger.js).
// Stripe е двойник — нищо не излиза навън.
const Database = require('better-sqlite3');
const { ensureStripeTables, syncStripe, syncStripeSafe, lastStatus, _test } = require('./stripeSync');
const { stripePayments, stripePayouts, stripePayoutLines, paymentTotals } = require('./stripeLedger');

const ts = (iso) => Math.floor(Date.parse(iso) / 1000);

function page(arr, p) {
  const i = p.starting_after ? arr.findIndex(x => x.id === p.starting_after) + 1 : 0;
  return { data: arr.slice(i, i + p.limit), has_more: i + p.limit < arr.length };
}
function fakeStripe({ txns = [], payouts = [], byPayout = {}, balance = null, fail = null }) {
  const calls = [];
  return {
    calls,
    balanceTransactions: { list: async (p) => {
      calls.push(['bt', p.payout || null]);
      if (fail) throw new Error(fail);
      return page(p.payout ? (byPayout[p.payout] || []) : txns, p);
    } },
    payouts: { list: async (p) => { calls.push(['po']); return page(payouts, p); } },
    balance: { retrieve: async () => balance || { available: [], pending: [] } },
  };
}

// Наем 500 € (карта, сесия), депозит 383 € (SEPA autopay), интернет 25 €, връщане −25 €.
const CH_RENT = { id: 'txn_rent', type: 'charge', reporting_category: 'charge', amount: 50000, fee: 765, net: 49235,
  currency: 'eur', created: ts('2026-11-30T22:30:00Z'), available_on: ts('2026-12-02T00:00:00Z'), status: 'available',
  description: 'Наем', source: { id: 'ch_1', object: 'charge', payment_intent: 'pi_rent', billing_details: { email: 'nae@x.bg' } } };
const CH_DEP = { id: 'txn_dep', type: 'payment', amount: 38300, fee: 35, net: 38265, currency: 'eur',
  created: ts('2026-12-03T09:00:00Z'), available_on: ts('2026-12-08T00:00:00Z'), status: 'available',
  source: { id: 'py_1', payment_intent: { id: 'pi_dep' }, receipt_email: 'dep@x.bg' } };
const CH_NET = { id: 'txn_net', type: 'charge', amount: 2500, fee: 63, net: 2437, currency: 'eur',
  created: ts('2026-12-04T09:00:00Z'), available_on: ts('2026-12-06T00:00:00Z'), status: 'available',
  source: { id: 'ch_2', payment_intent: 'pi_net' } };
const RE_NET = { id: 'txn_ref', type: 'refund', amount: -2500, fee: 0, net: -2500, currency: 'eur',
  created: ts('2026-12-05T09:00:00Z'), available_on: ts('2026-12-05T09:00:00Z'), status: 'available',
  source: { id: 're_1', payment_intent: 'pi_net' } };
const PO_TXN = { id: 'txn_po', type: 'payout', amount: -87500, fee: 0, net: -87500, currency: 'eur',
  created: ts('2026-12-08T03:00:00Z'), source: { id: 'po_1' } };
const PO_1 = { id: 'po_1', amount: 87500, currency: 'eur', created: ts('2026-12-08T03:00:00Z'),
  arrival_date: ts('2026-12-09T00:00:00Z'), status: 'paid', method: 'standard', automatic: true,
  statement_descriptor: 'STRIPE' };
const PO_MANUAL = { id: 'po_2', amount: 1000, currency: 'eur', created: ts('2026-12-10T03:00:00Z'),
  arrival_date: ts('2026-12-11T00:00:00Z'), status: 'in_transit', method: 'standard', automatic: false };

let db;
beforeEach(() => {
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
    INSERT INTO properties VALUES (1, 'Ишарков 24, ап.66'), (2, 'Фонтани ап.45');
    INSERT INTO rent_invoices VALUES
      (10, '2000001436', 'наем', '2026-12', 500, NULL, 'Лука Е', 'Лука', 1),
      (11, '2000001500', 'депозит', '2026-12', 383, NULL, '', 'Лисова', 1),
      (12, '1000000088', 'интернет', '2026-12', 25, NULL, 'MARIO FILIP D MICHIELS', 'Марио', 2);
    INSERT INTO stripe_payments VALUES (1, 10, 'cs_1', 'pi_rent'), (2, 11, NULL, 'pi_dep');
    INSERT INTO internet_accounts VALUES (7, 2);
    INSERT INTO internet_purchases VALUES (3, 7, 'Net 500', 12, 'pi_net');
  `);
  ensureStripeTables(db);
});
afterEach(() => db.close());

test('софийско време: 22:30 UTC на 30.11 е вече 1 декември', () => {
  expect(_test.sofia(ts('2026-11-30T22:30:00Z'))).toBe('2026-12-01 00:30:00');
  expect(_test.sofiaDate(ts('2026-07-15T21:30:00Z'))).toBe('2026-07-16'); // лятно UTC+3
});

test('listAll обхожда всички страници', async () => {
  const arr = Array.from({ length: 5 }, (_, i) => ({ id: 'x' + i }));
  const seen = await _test.listAll(async (p) => page(arr, p), { limit: 2 });
  expect(seen.map(x => x.id)).toEqual(['x0', 'x1', 'x2', 'x3', 'x4']);
});

test('синхронизация: движения, преводи, разбивка, баланс', async () => {
  const s = fakeStripe({
    txns: [CH_RENT, CH_DEP, CH_NET, RE_NET, PO_TXN], payouts: [PO_1, PO_MANUAL],
    byPayout: { po_1: [CH_RENT, CH_DEP, CH_NET, RE_NET, PO_TXN] },
    balance: { available: [{ amount: 1234, currency: 'eur' }], pending: [{ amount: 500, currency: 'eur' }] },
  });
  const r = await syncStripe(db, s, { now: Date.parse('2026-12-11T10:00:00Z') });
  expect(r).toMatchObject({ ok: true, txns: 5, payouts: 2, linked_payouts: 1 });
  expect(r.balance).toEqual({ available: [{ amount: 12.34, currency: 'EUR' }], pending: [{ amount: 5, currency: 'EUR' }] });
  expect(lastStatus(db).ok).toBe(true);

  const rent = db.prepare("SELECT * FROM stripe_balance_txns WHERE id='txn_rent'").get();
  expect(rent).toMatchObject({ amount: 500, fee: 7.65, net: 492.35, currency: 'EUR', payment_intent_id: 'pi_rent',
    customer_email: 'nae@x.bg', payout_id: 'po_1', created_at: '2026-12-01 00:30:00', available_on: '2026-12-02' });
  expect(db.prepare("SELECT payment_intent_id FROM stripe_balance_txns WHERE id='txn_dep'").get().payment_intent_id).toBe('pi_dep');
  // самият превод не е „плащане" в разбивката
  expect(db.prepare("SELECT payout_id FROM stripe_balance_txns WHERE id='txn_po'").get().payout_id).toBeNull();
  // ръчният превод няма разбивка в Stripe — не се пита
  expect(s.calls.filter(c => c[0] === 'bt' && c[1] === 'po_2')).toHaveLength(0);
});

test('повторната синхронизация не дублира и не разбива пак свързан превод', async () => {
  const s = fakeStripe({ txns: [CH_RENT, CH_DEP], payouts: [PO_1], byPayout: { po_1: [CH_RENT, CH_DEP] } });
  await syncStripe(db, s);
  await syncStripe(db, s);
  expect(db.prepare('SELECT COUNT(*) n FROM stripe_balance_txns').get().n).toBe(2);
  expect(s.calls.filter(c => c[0] === 'bt' && c[1] === 'po_1')).toHaveLength(1);
  expect(db.prepare("SELECT payout_id FROM stripe_balance_txns WHERE id='txn_dep'").get().payout_id).toBe('po_1');
});

test('грешка от Stripe: записва се, пази последната успешна', async () => {
  await syncStripe(db, fakeStripe({ txns: [CH_RENT] }), { now: Date.parse('2026-12-10T10:00:00Z') });
  const r = await syncStripeSafe(db, fakeStripe({ fail: 'Invalid API Key' }));
  expect(r.ok).toBe(false);
  expect(r.error).toBe('Invalid API Key');
  expect(r.last_ok_at).toBe('2026-12-10T10:00:00.000Z');
  expect(await syncStripeSafe(db, null)).toMatchObject({ ok: false });
});

test('изгледът: всяко плащане с фактурата си, преводът — сверен', async () => {
  await syncStripe(db, fakeStripe({
    txns: [CH_RENT, CH_DEP, CH_NET, RE_NET, PO_TXN], payouts: [PO_1],
    byPayout: { po_1: [CH_RENT, CH_DEP, CH_NET, RE_NET, PO_TXN] },
  }));
  const rows = stripePayments(db, '2026-12-01', '2026-12-31');
  expect(rows.map(r => [r.what, r.invoice_number, r.recipient, r.property])).toEqual([
    ['Наем', '2000001436', 'Лука Е', 'Ишарков 24, ап.66'],
    ['Депозит', '2000001500', 'Лисова', 'Ишарков 24, ап.66'],
    ['Интернет · Net 500', '1000000088', 'MARIO FILIP D MICHIELS', 'Фонтани ап.45'],
    ['Връщане — Интернет · Net 500', '1000000088', 'MARIO FILIP D MICHIELS', 'Фонтани ап.45'],
  ]);
  expect(rows[0]).toMatchObject({ payout_id: 'po_1', payout_arrival: '2026-12-09', fee: 7.65 });
  expect(paymentTotals(rows)).toEqual({ EUR: { gross: 883, fee: 8.63, net: 874.37, n: 4 } });
  // 30.11 по UTC е 01.12 по София → влиза в декември, не в ноември
  expect(stripePayments(db, '2026-11-01', '2026-11-30')).toHaveLength(0);

  const [po] = stripePayouts(db, '2026-12-01', '2026-12-31');
  expect(po).toMatchObject({ id: 'po_1', amount: 875, count: 4, gross: 883, fee: 8.63, net: 874.37, reconciled: false });
  expect(stripePayoutLines(db, '2026-12-09', '2026-12-09')).toHaveLength(4);
});

test('задържането на мин. баланс не е плащане, но влиза в превода', async () => {
  const at = Math.floor(Date.parse('2026-12-02T08:00:00Z') / 1000);
  const HOLD = { id: 'txn_hold', type: 'payout_minimum_balance_hold', amount: -500, fee: 0, net: -500, currency: 'eur', created: at, available_on: at, status: 'available', source: null };
  const REL = { id: 'txn_rel', type: 'payout_minimum_balance_release', amount: 500, fee: 0, net: 500, currency: 'eur', created: at, available_on: at, status: 'available', source: null };
  const po = { ...PO_1, amount: 49235 + 38265 - 500 };
  await syncStripe(db, fakeStripe({ txns: [CH_RENT, CH_DEP, HOLD, REL], payouts: [po], byPayout: { po_1: [CH_RENT, CH_DEP, HOLD] } }));
  expect(stripePayments(db, '2026-12-01', '2026-12-31').map(r => r.id)).toEqual(['txn_rent', 'txn_dep']);
  expect(stripePayouts(db, '2026-12-01', '2026-12-31')[0]).toMatchObject({ count: 2, net: 870, amount: 870, reconciled: true });
  const lines = stripePayoutLines(db, '2026-12-09', '2026-12-09');
  expect(lines.map(r => r.what)).toContain('Задържано от Stripe (мин. баланс)');
});

test('сверено, когато нетото на движенията = сумата на превода', async () => {
  const po = { ...PO_1, amount: 49235 + 38265 };
  await syncStripe(db, fakeStripe({ txns: [CH_RENT, CH_DEP], payouts: [po], byPayout: { po_1: [CH_RENT, CH_DEP] } }));
  expect(stripePayouts(db, '2026-12-01', '2026-12-31')[0]).toMatchObject({ amount: 875, net: 875, reconciled: true });
});
