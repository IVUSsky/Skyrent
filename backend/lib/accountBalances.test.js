// Салдо по сметка — котвата и дублираните движения.
//
// Повод (13.12.2026): фирмената сметка в приложението беше −1 310 € при реални
// 21 910,85 € по извлечението към 15.11. Котвата беше начално салдо отпреди
// години, движенията от xlsx и PDF се броят двойно, а крайното салдо от новия
// формат на PDF не се четеше.
const Database = require('better-sqlite3');
const { runTenantMigrations } = require('../db/migrations');
const { computeAccountBalances, anchorsFor } = require('./accountBalances');

const IBAN = 'BG75FIRM';
let db;
beforeEach(() => {
  db = new Database(':memory:');
  const log = console.log;
  console.log = () => {};
  try { runTenantMigrations(db); } finally { console.log = log; }
});
afterEach(() => db.close());

const session = (o) => db.prepare(`INSERT INTO import_sessions
  (filename, tx_count, month_from, month_to, account_iban, account_scope, opening_balance, closing_balance, account_currency, period_from, period_to)
  VALUES (@filename, 0, @month_from, @month_to, @iban, @scope, @opening, @closing, @currency, @period_from, @period_to)`).run({
  filename: 'f', month_from: null, month_to: null, iban: IBAN, scope: 'business', opening: null, closing: null,
  currency: 'EUR', period_from: null, period_to: null, ...o,
}).lastInsertRowid;
const tx = (session_id, дата, operation, сума, o = {}) => db.prepare(`INSERT INTO transactions
  (session_id, дата, вальор, контрагент, основание, сума, operation, категория, месец, currency, scope)
  VALUES (?, ?, ?, ?, ?, ?, ?, '', ?, ?, 'business')`).run(
  session_id, дата, o.вальор || null, o.контрагент || 'Наемател', o.основание || 'наем', сума, operation,
  дата.slice(0, 7), o.currency || 'EUR');
const acc = () => computeAccountBalances(db, new Date('2026-12-13T12:00:00Z')).акаунти.find(a => a.iban === IBAN);

describe('котва', () => {
  it('крайното салдо от последното извлечение бие старото начално салдо', () => {
    const old = session({ month_from: '2025-02', opening: 2431.91, period_from: '2022-05-01', period_to: '2026-06-08', closing: 5000 });
    tx(old, '2025-03-01', 'Кт', 999);                       // преди котвата — не се брои
    const s = session({ month_from: '2026-10', opening: 9157.96, closing: 21910.85, period_from: '2026-10-01', period_to: '2026-11-15' });
    tx(s, '2026-11-15', 'Кт', 100);                         // в деня на котвата — вече е в салдото
    tx(s, '2026-11-20', 'Кт', 500);
    tx(s, '2026-11-25', 'Дт', 200, { контрагент: 'ЧЕЗ', основание: 'ток' });
    const a = acc();
    expect(a.opening_source).toBe('statement_closing');
    expect(a.opening_as_of).toBe('2026-11-15');
    expect(a.balance).toBe(22210.85);
    expect(a.tx_count).toBe(2);
    expect(a.as_of).toBe('2026-11-25');
  });

  it('ръчното салдо, ако е по-ново от извлечението; при равна дата — също ръчното', () => {
    session({ closing: 1000, period_from: '2026-10-01', period_to: '2026-11-15' });
    db.prepare("INSERT INTO settings (key, value) VALUES ('account_baseline', ?)")
      .run(JSON.stringify({ [IBAN]: { opening: 1234, as_of: '2026-11-15' } }));
    expect(acc().opening_source).toBe('manual');
    expect(acc().balance).toBe(1234);
  });

  it('по-ново извлечение бие по-старо ръчно салдо', () => {
    session({ closing: 1000, period_from: '2026-10-01', period_to: '2026-11-15' });
    db.prepare("INSERT INTO settings (key, value) VALUES ('account_baseline', ?)")
      .run(JSON.stringify({ [IBAN]: { opening: 45510, as_of: '2026-06-02' } }));
    expect(acc().opening_source).toBe('statement_closing');
    expect(acc().balance).toBe(1000);
  });

  it('старият начин без крайно салдо: началното салдо + движенията от деня му', () => {
    const s = session({ month_from: '2026-02', opening: 100, period_from: '2026-02-01' });
    tx(s, '2026-02-01', 'Кт', 50);
    tx(s, '2026-02-03', 'Дт', 30, { контрагент: 'Магазин', основание: 'покупка' });
    const a = acc();
    expect(a.opening_source).toBe('pdf_opening');
    expect(a.balance).toBe(120);
  });

  it('салдо в лева (сметка в BGN) се превръща в евро', () => {
    session({ closing: 1955.83, currency: 'BGN', period_from: '2025-11-01', period_to: '2025-11-30' });
    expect(acc().balance).toBe(1000);
  });

  it('без котва → needs_baseline', () => {
    const s = session({});
    tx(s, '2026-11-20', 'Кт', 500);
    expect(acc().needs_baseline).toBe(true);
    expect(acc().balance).toBeNull();
  });

  it('anchorsFor подрежда най-късната първа', () => {
    const list = anchorsFor(IBAN, [
      { id: 1, opening_balance: 10, period_from: '2026-01-01', account_currency: 'EUR' },
      { id: 2, closing_balance: 20, period_to: '2026-11-15', account_currency: 'EUR' },
    ], { [IBAN]: { opening: 30, as_of: '2026-06-02' } });
    expect(list.map(a => a.source)).toEqual(['statement_closing', 'manual', 'pdf_opening']);
  });
});

describe('движенията след котвата', () => {
  it('едно и също плащане от xlsx и от PDF се брои веднъж (дата и час ≠ вальор)', () => {
    const pdf = session({ closing: 1000, period_from: '2026-10-01', period_to: '2026-11-15' });
    const xlsx = session({});
    tx(xlsx, '2026-11-17', 'Дт', 80, { вальор: '2026-11-19', контрагент: 'IKEA', основание: 'ПОС плащане' });
    tx(pdf, '2026-11-19', 'Дт', 80, { контрагент: 'IKEA', основание: 'ПОС плащане 80.00 EUR' });
    const a = acc();
    expect(a.balance).toBe(920);
    expect(a.duplicates_skipped).toBe(1);
  });

  it('вальорът решава дали движението е след котвата', () => {
    const pdf = session({ closing: 1000, period_from: '2026-10-01', period_to: '2026-11-15' });
    // картово плащане от 14.11 с вальор 16.11 — НЕ е в крайното салдо към 15.11
    tx(pdf, '2026-11-14', 'Дт', 50, { вальор: '2026-11-16', контрагент: 'Билла' });
    expect(acc().balance).toBe(950);
  });

  it('движение в лева отпреди 2026 се брои в евро', () => {
    const s = session({ month_from: '2025-12', opening: 0, period_from: '2025-12-01', currency: 'EUR' });
    tx(s, '2025-12-10', 'Кт', 195.58, { currency: 'BGN' });
    expect(acc().balance).toBe(100);
  });
});

describe('висящи към крайното салдо', () => {
  // Пример от 13.12.2026: извлечението към 13.12 (неделя) няма авторизациите от
  // 11–13.12 и превода от 13.12 — в xlsx ги има, банката още не ги е осчетоводила.
  it('висящите от другото качване се вадят от крайното салдо', () => {
    const xlsx = session({ month_from: '2026-12' });
    const a1 = tx(xlsx, '2026-12-11', 'Дт', 89.55, { контрагент: 'LIDL', основание: 'Авторизация: ПОС Плащане 89.55 EUR LIDL' }).lastInsertRowid;
    const a2 = tx(xlsx, '2026-12-13', 'Дт', 145, { контрагент: 'ЛУИС КАРОЛ', основание: 'ИВО 5Б' }).lastInsertRowid;
    tx(xlsx, '2026-12-10', 'Дт', 30, { контрагент: 'BILLA', основание: 'ПОС плащане 30.00' });   // осчетоводено — в салдото е
    const pdf = session({ month_from: '2026-09', opening: 45826.01, closing: 37583.39, period_from: '2026-09-01', period_to: '2026-12-13' });
    db.prepare('UPDATE import_sessions SET pending_json = ? WHERE id = ?').run(JSON.stringify([a1, a2]), pdf);
    const a = acc();
    expect(a.opening_source).toBe('statement_closing');
    expect(a.balance).toBe(37348.84);
    expect(a.висящи).toEqual({ брой: 2, сума: -234.55 });
  });

  it('без списък с висящи — крайното салдо както е', () => {
    const pdf = session({ month_from: '2026-09', opening: 1, closing: 500, period_from: '2026-09-01', period_to: '2026-12-13' });
    tx(pdf, '2026-12-12', 'Дт', 10);
    expect(acc().balance).toBe(500);
    expect(acc().висящи).toBeNull();
  });

  it('при две качвания на едно извлечение котвата е по-новото (то носи висящите)', () => {
    const xlsx = session({ month_from: '2026-12' });
    const p = tx(xlsx, '2026-12-12', 'Дт', 54.4, { контрагент: 'TECHNOPOLIS', основание: 'Авторизация: ПОС Плащане 54.40' }).lastInsertRowid;
    session({ month_from: '2026-09', opening: 1, closing: 26457.27, period_from: '2026-09-01', period_to: '2026-12-13' });
    const again = session({ month_from: '2026-09', opening: 1, closing: 26457.27, period_from: '2026-09-01', period_to: '2026-12-13' });
    db.prepare('UPDATE import_sessions SET pending_json = ? WHERE id = ?').run(JSON.stringify([p]), again);
    expect(acc().balance).toBe(26402.87);
  });
});

describe('последно качване', () => {
  it('last_import = най-новото качване на сметката', () => {
    const a = session({ month_from: '2026-04' });
    db.prepare("UPDATE import_sessions SET imported_at = '2026-06-02 14:34:39' WHERE id = ?").run(a);
    const b = session({ month_from: '2026-04' });
    db.prepare("UPDATE import_sessions SET imported_at = '2026-12-13 15:33:56' WHERE id = ?").run(b);
    db.prepare(`INSERT INTO settings (key, value) VALUES ('account_baseline', ?)`).run(JSON.stringify({ [IBAN]: { opening: 16.26, as_of: '2026-06-02' } }));
    expect(acc().last_import).toBe('2026-12-13');
  });
});
