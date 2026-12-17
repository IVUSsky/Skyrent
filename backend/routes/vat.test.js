// /api/vat — качване на файловете от НАП, прегледът по месеци, правата.
const Database = require('better-sqlite3');
const express = require('express');
const http = require('http');
const makeRouter = require('./vat');
const { ensureVatTables } = require('../lib/vatStore');
const { napFiles, VAT } = require('../lib/vatTestFixtures.test-helper');

let db, server, base, user;

const NOV = {
  per: '202611',
  sales: [
    { number: '0000000101', date: '05/11/2026', base: 1000, vat: 200 },
    { number: '0000000102', date: '06/11/2026', base: 500, vat: 100 },
  ],
  purch: [{ number: '5001', date: '03/11/2026', base: 300, vat: 60, cp: '200000001' }],
};

beforeEach(async () => {
  user = { role: 'accountant', organization_id: 1, username: 'acct_test' };
  db = new Database(':memory:');
  db.exec(`
    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE properties (id INTEGER PRIMARY KEY, адрес TEXT);
    CREATE TABLE rent_invoices (id INTEGER PRIMARY KEY, invoice_number TEXT, type TEXT DEFAULT 'invoice', product TEXT,
      tax_event_date TEXT, issued_at TEXT, month TEXT, recipient_name TEXT, tenant_name TEXT, amount REAL, vat_rate REAL,
      vat_amount REAL, total REAL, paid_at TEXT, sent_at TEXT, property_id INTEGER, issuer_owner_id INTEGER);
    CREATE TABLE expense_invoices (id INTEGER PRIMARY KEY, invoice_number TEXT, invoice_date TEXT, supplier_name TEXT,
      supplier_eik TEXT, amount_no_vat REAL, vat_amount REAL, amount REAL, currency TEXT, bank_tx_id INTEGER,
      scope TEXT DEFAULT 'business', status TEXT DEFAULT 'done', месец TEXT);
    CREATE TABLE import_sessions (id INTEGER PRIMARY KEY, account_iban TEXT);
    CREATE TABLE transactions (id INTEGER PRIMARY KEY, дата TEXT, месец TEXT, контрагент TEXT, основание TEXT, сума REAL,
      operation TEXT, категория TEXT, property_id INTEGER, currency TEXT, scope TEXT, session_id INTEGER);
    INSERT INTO properties VALUES (1, 'ап. 1');
    INSERT INTO rent_invoices (id, invoice_number, issued_at, month, recipient_name, amount, vat_rate, vat_amount, total, property_id) VALUES
      (1, '0000000101', '2026-11-05', '2026-11', 'Наемател', 1000, 20, 200, 1200, 1),
      (2, '0000000102', '2026-11-06', '2026-11', 'Наемател 2', 500, 20, 100, 600, 1),
      (3, '0000000103', '2026-11-20', '2026-11', 'Наемател 3', 250, 20, 50, 300, 1);
    INSERT INTO expense_invoices (id, invoice_number, invoice_date, supplier_eik, amount_no_vat, vat_amount, amount, currency) VALUES
      (11, '5001', '2026-11-03', '200000001', 300, 60, 360, 'EUR');
    INSERT INTO import_sessions VALUES (1, 'BG00TEST');
    INSERT INTO transactions (id, дата, контрагент, основание, сума, operation, currency, scope, session_id) VALUES
      (100, '2026-12-10', 'ТД НАП', 'ДДС 11.2026', 240, 'Дт', 'EUR', 'business', 1);
  `);
  db.prepare("INSERT INTO settings VALUES ('issuer', ?)").run(JSON.stringify({ vat_number: VAT }));
  ensureVatTables(db);
  const app = express();
  app.use((req, _res, next) => { req.user = user; next(); });
  app.use('/api/vat', makeRouter(db, { orgContext: (_req, _res, next) => next() }));
  server = http.createServer(app);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
afterEach(async () => { await new Promise(r => server.close(r)); db.close(); });

async function upload(files) {
  const fd = new FormData();
  for (const [name, buf] of Object.entries(files)) fd.append('files', new Blob([buf]), name);
  const r = await fetch(`${base}/api/vat/upload`, { method: 'POST', body: fd });
  return { status: r.status, body: await r.json() };
}
const rename = (f) => ({ 'DEKLAR.TXT': f.DEKLAR, 'PRODAGBI.TXT': f.PRODAGBI, 'POKUPKI.TXT': f.POKUPKI });

test('счетоводителят качва месеца → сверката и плащането', async () => {
  const up = await upload(rename(napFiles(NOV)));
  expect(up.status).toBe(200);
  expect(up.body.results).toEqual([{ period: '202611', ok: true, added: ['DEKLAR', 'POKUPKI', 'PRODAGBI'], files: ['DEKLAR', 'POKUPKI', 'PRODAGBI'] }]);

  const p = await (await fetch(`${base}/api/vat/period/2026-11`)).json();
  expect(p.decl).toMatchObject({ sales_vat: 300, credit: 60, payable: 240, currency: 'EUR' });
  expect(p.sales.counts).toMatchObject({ ok: 2, missing: 1 });
  expect(p.sales.missing[0].number).toBe('0000000103');
  expect(p.purch.counts).toMatchObject({ ok: 1 });
  expect(p.payment).toMatchObject({ status: 'paid', due: 240 });
  expect(p.payment.paid.id).toBe(100);
  expect(p.skyrent).toMatchObject({ vat: 350 });
  expect(p.meta.uploaded_by).toBe('acct_test');

  const o = await (await fetch(`${base}/api/vat/overview?year=2026`)).json();
  const nov = o.months.find(m => m.period === '202611');
  expect(nov).toMatchObject({ uploaded: true, sales: { ok: 2, missing: 1 }, payment: { status: 'paid' } });
  expect(o.months.find(m => m.period === '202601')).toMatchObject({ uploaded: false });
  expect(o.issuer_vat).toBe(VAT);
});

test('на части: първо декларацията, после дневниците', async () => {
  const f = napFiles(NOV);
  expect((await upload({ 'DEKLAR.TXT': f.DEKLAR })).body.results[0]).toMatchObject({ ok: true, files: ['DEKLAR'] });
  const second = await upload({ 'PRODAGBI.TXT': f.PRODAGBI, 'POKUPKI.TXT': f.POKUPKI });
  expect(second.body.results[0]).toMatchObject({ ok: true, files: ['DEKLAR', 'POKUPKI', 'PRODAGBI'] });
});

test('дневник, който не отговаря на каченото, не се записва', async () => {
  const f = napFiles(NOV);
  await upload({ 'DEKLAR.TXT': f.DEKLAR });
  const bad = napFiles({ ...NOV, sales: NOV.sales.slice(0, 1) });
  const r = await upload({ 'PRODAGBI.TXT': bad.PRODAGBI });
  expect(r.body.results[0]).toMatchObject({ ok: false });
  expect(r.body.results[0].error).toMatch(/2 документа/);
  const p = await (await fetch(`${base}/api/vat/period/202611`)).json();
  expect(p.meta.files).toEqual(['DEKLAR']);
});

test('файлове на друга фирма → отказ', async () => {
  const r = await upload(rename(napFiles({ ...NOV, vat: 'BG999999999' })));
  expect(r.body.results[0]).toMatchObject({ ok: false });
  expect(r.body.results[0].error).toMatch(/BG999999999/);
  expect(db.prepare('SELECT COUNT(*) n FROM vat_periods').get().n).toBe(0);
});

test('без файлове от НАП → 400', async () => {
  const r = await upload({ 'snimka.jpg': Buffer.from('x') });
  expect(r.status).toBe(400);
});

test('махане — само админ', async () => {
  await upload(rename(napFiles(NOV)));
  const a = await fetch(`${base}/api/vat/period/202611`, { method: 'DELETE' });
  expect(a.status).toBe(403);
  user = { role: 'admin', organization_id: 1 };
  const b = await fetch(`${base}/api/vat/period/202611`, { method: 'DELETE' });
  expect(await b.json()).toEqual({ deleted: 1 });
});

test('друга роля → 403', async () => {
  user = { role: 'broker', organization_id: 1 };
  expect((await fetch(`${base}/api/vat/overview`)).status).toBe(403);
});
