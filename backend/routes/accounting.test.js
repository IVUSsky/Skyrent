// /api/accounting — счетоводният преглед: само фирмените сметки и разходи.
const Database = require('better-sqlite3');
const express = require('express');
const http = require('http');
const makeRouter = require('./accounting');

let db, server, base, role;

beforeEach(async () => {
  role = 'accountant';
  db = new Database(':memory:');
  db.exec(`
    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE properties (id INTEGER PRIMARY KEY, адрес TEXT);
    CREATE TABLE import_sessions (id INTEGER PRIMARY KEY, filename TEXT, imported_at DATETIME, account_iban TEXT);
    CREATE TABLE transactions (id INTEGER PRIMARY KEY, session_id INTEGER, дата DATE, контрагент TEXT, основание TEXT,
      сума REAL, operation TEXT, категория TEXT, property_id INTEGER, месец TEXT, currency TEXT, scope TEXT);
    CREATE TABLE expense_invoices (id INTEGER PRIMARY KEY, status TEXT, supplier_name TEXT, amount REAL, currency TEXT,
      reason TEXT, property_id INTEGER, expense_category TEXT, месец TEXT, paid INTEGER DEFAULT 0, paid_date DATE,
      invoice_number TEXT, invoice_date DATE, supplier_eik TEXT, amount_no_vat REAL, vat_amount REAL,
      payment_type TEXT, scope TEXT);
    INSERT INTO settings VALUES ('account_scope_map', '{"BG00FIRM":"business","BG00LICHNA":"personal"}');
    INSERT INTO properties (id, адрес) VALUES (1, 'ап. "Изгрев" 1');
    INSERT INTO import_sessions VALUES (1, 'firm.xlsx', '2026-12-01', 'BG00FIRM'), (2, 'lichna.xlsx', '2026-12-01', 'BG00LICHNA');
    INSERT INTO transactions (session_id, дата, контрагент, основание, сума, operation, категория, property_id, месец, currency, scope) VALUES
      (1, '2026-11-05', 'Наемател', 'наем ноември', 1200.5, 'Кт', 'наем', 1, '2026-11', 'EUR', 'business'),
      (1, '2026-11-20', 'ЧЕЗ', 'ток', 80, 'Дт', 'ток', 1, '2026-11', 'EUR', 'business'),
      (1, '2026-10-30', 'Стар', 'извън периода', 999, 'Кт', 'наем', 1, '2026-10', 'EUR', 'business'),
      (2, '2026-11-06', 'Лично', 'лична сметка', 500, 'Кт', 'наем', 1, '2026-11', 'EUR', 'business');
    INSERT INTO expense_invoices (status, supplier_name, supplier_eik, invoice_number, invoice_date, amount_no_vat, vat_amount, amount, currency, expense_category, месец, property_id, paid, paid_date, scope) VALUES
      ('done', 'Топлофикация', '831609046', '0001', '2026-11-10', 100, 20, 120, 'EUR', 'отопление', '2026-11', 1, 1, '2026-11-15', 'business'),
      ('done', 'Без дата', NULL, NULL, NULL, NULL, NULL, 50, 'EUR', 'други', '2026-11', NULL, 0, NULL, NULL),
      ('done', 'Лична', NULL, '9', '2026-11-11', NULL, NULL, 70, 'EUR', 'храна', '2026-11', NULL, 0, NULL, 'personal'),
      ('processing', 'Неразчетена', NULL, NULL, '2026-11-12', NULL, NULL, 10, 'EUR', NULL, '2026-11', NULL, 0, NULL, 'business'),
      ('pending', '', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '2026-11', NULL, 0, NULL, NULL),
      ('done', 'Декември', NULL, '2', '2026-12-01', NULL, NULL, 30, 'EUR', 'други', '2026-12', NULL, 0, NULL, 'business');
  `);
  const app = express();
  app.use((req, _res, next) => { req.user = { role }; next(); });
  app.use('/api/accounting', makeRouter(db));
  server = http.createServer(app);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});

afterEach(async () => {
  await new Promise(r => server.close(r));
  db.close();
});

const NOV = 'from=2026-11-01&to=2026-11-30';

// fetch().text() маха BOM-а — проверяваме байтовете (Excel го иска за кирилицата).
async function csvText(r) {
  const buf = Buffer.from(await r.arrayBuffer());
  expect([...buf.subarray(0, 3)]).toEqual([0xEF, 0xBB, 0xBF]);
  return buf.subarray(3).toString('utf8');
}

test('банка: само фирмената сметка и само периодът', async () => {
  const r = await fetch(`${base}/api/accounting/bank?${NOV}`);
  expect(r.status).toBe(200);
  const j = await r.json();
  expect(j.source).toBe('accounts');
  expect(j.accounts).toEqual(['BG00FIRM']);
  expect(j.rows.map(x => x.counterparty)).toEqual(['Наемател', 'ЧЕЗ']);
  expect(j.rows[0]).toMatchObject({ direction: 'in', amount: 1200.5, property: 'ап. "Изгрев" 1', account: 'BG00FIRM' });
  expect(j.rows[1].direction).toBe('out');
  expect(j.totals).toEqual({ EUR: { in: 1200.5, out: 80 } });
});

test('банка CSV: BOM, заглавие, запетая за десетичен знак, ескейпнати кавички', async () => {
  const r = await fetch(`${base}/api/accounting/bank.csv?${NOV}`);
  expect(r.status).toBe(200);
  expect(r.headers.get('content-type')).toMatch(/text\/csv/);
  expect(r.headers.get('content-disposition')).toContain('bank_2026-11-01_2026-11-30.csv');
  const lines = (await csvText(r)).split('\n');
  expect(lines[0]).toBe('"Дата","Посока","Сума","Валута","Контрагент","Основание","Категория","Имот","Сметка"');
  expect(lines[1]).toBe('"05.11.2026","Приход (Кт)","1200,50","EUR","Наемател","наем ноември","наем","ап. ""Изгрев"" 1","BG00FIRM"');
  expect(lines).toHaveLength(3);
  expect(lines.join('\n')).not.toContain('лична сметка');
});

test('разходи: само фирмените и разчетените; без дата → по счетоводния месец', async () => {
  const r = await fetch(`${base}/api/accounting/expenses?${NOV}`);
  const j = await r.json();
  expect(j.rows.map(x => x.supplier)).toEqual(['Без дата', 'Топлофикация']);
  expect(j.rows[1]).toMatchObject({ net: 100, vat: 20, total: 120, eik: '831609046', paid: true, property: 'ап. "Изгрев" 1' });
});

test('разходи CSV', async () => {
  const lines = (await csvText(await fetch(`${base}/api/accounting/expenses.csv?${NOV}`))).split('\n');
  expect(lines[0]).toMatch(/^"Дата на фактурата",/);
  expect(lines).toHaveLength(3);
  expect(lines[2]).toBe('"10.11.2026","0001","Топлофикация","831609046","100,00","20,00","120,00","EUR","отопление","2026-11","ап. ""Изгрев"" 1","да","15.11.2026","",""');
});

test('наемател и брокер нямат достъп', async () => {
  for (const r0 of ['tenant', 'broker']) {
    role = r0;
    expect((await fetch(`${base}/api/accounting/bank?${NOV}`)).status).toBe(403);
    expect((await fetch(`${base}/api/accounting/expenses.csv?${NOV}`)).status).toBe(403);
  }
  role = 'admin';
  expect((await fetch(`${base}/api/accounting/bank?${NOV}`)).status).toBe(200);
});

test('обърнат период → 400', async () => {
  expect((await fetch(`${base}/api/accounting/bank?from=2026-12-01&to=2026-11-01`)).status).toBe(400);
});
