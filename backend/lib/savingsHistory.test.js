// История на събраните пари: салда назад от днес, проверка срещу извлеченията, темпо, прогноза.
const Database = require('better-sqlite3');
const { runTenantMigrations } = require('../db/migrations');
const { bankSeries, buildHistory, pace, projection, monthEnds, prevDay, savingsHistory } = require('./savingsHistory');
const { buildSavings } = require('./savingsSummary');
const { computeAccountBalances } = require('./accountBalances');

const NOW = new Date('2026-12-13T12:00:00Z');

describe('месеци', () => {
  it('последните 3 приключили месеца + предишен ден', () => {
    expect(monthEnds(NOW, 3)).toEqual(['2026-09-30', '2026-10-31', '2026-11-30']);
    expect(monthEnds(new Date('2026-01-05T00:00:00Z'), 2)).toEqual(['2025-11-30', '2025-12-31']);
    expect(prevDay('2026-09-01')).toBe('2026-08-31');
  });
});

describe('банкова сметка назад от днес', () => {
  const dates = ['2026-09-30', '2026-10-31', '2026-11-30'];
  const tx = [
    { дата: '2026-10-05', eur: 10000 },  // заплата
    { дата: '2026-10-20', eur: -2000 },
    { дата: '2026-11-05', eur: 10000 },
    { дата: '2026-12-05', eur: 10000 },
  ];
  it('салдата в края на месеца излизат от днешното минус движенията след това', () => {
    const s = bankSeries({ balanceNow: 40000, tx, checks: [{ дата: '2026-12-13', сума: 40000 }], dates });
    expect(s.стойности).toEqual([12000, 20000, 30000]);
  });
  it('минала проверка в началото → всичко след нея е доказано', () => {
    const s = bankSeries({ balanceNow: 40000, tx, dates, checks: [
      { дата: '2026-08-31', сума: 12000 }, { дата: '2026-12-13', сума: 40000 }] });
    expect(s.от).toBe('2026-08-31');
  });
  it('провалена проверка (липсват движения) → доказано е само след следващата минала', () => {
    const s = bankSeries({ balanceNow: 40000, tx, dates, checks: [
      { дата: '2026-08-31', сума: 12000 },
      { дата: '2026-10-31', сума: 25000 },   // банката казва 25 000, изчисленото е 20 000
      { дата: '2026-11-15', сума: 30000 },
      { дата: '2026-12-13', сума: 40000 }] });
    expect(s.проверки.find(c => c.дата === '2026-10-31').разлика).toBe(-5000);
    expect(s.от).toBe('2026-11-15');
  });
  it('отрицателно салдо в края на месец = провал (сметката няма овърдрафт)', () => {
    const s = bankSeries({ balanceNow: 5000, tx, dates, checks: [{ дата: '2026-12-13', сума: 5000 }] });
    expect(s.стойности[0]).toBeLessThan(0);
    expect(s.от).toBe('2026-12-13');
  });
});

describe('сбор, темпо, прогноза', () => {
  const dates = ['2026-08-31', '2026-09-30', '2026-10-31', '2026-11-30'];
  const bank = { ключ: 'bank:A', включен: true, balanceNow: 37583.39,
    series: { стойности: [45696, 8171, 15639, 25363], от: '2026-06-01' } };
  const t212 = { включен: true, сега: 20350.04, snaps: [
    { дата: '2026-05-31 20:31:34', сума: 1000 }, { дата: '2026-08-31 18:30:00', сума: 437.9 },
    { дата: '2026-09-30 18:30:00', сума: 20252.65 }, { дата: '2026-10-30 18:30:00', сума: 20290.94 },
    { дата: '2026-11-30 18:30:00', сума: 20332.21 }] };
  const nik = { сума: 20000, към_дата: '2026-09-23', включен: true };

  it('ръчният ред се брои от датата си; Trading 212 — по последната снимка', () => {
    const h = buildHistory({ dates, nowIso: '2026-12-13', today: '2026-12-13', banks: [bank], t212, items: [nik] });
    expect(h.месеци.map(m => m.сума)).toEqual([46133.9, 48423.65, 55929.94, 65695.21, 77933.43]);
    expect(h.месеци.every(m => m.доказано)).toBe(true);
    expect(h.доказано_от).toBe('2026-06-01');
  });

  it('изключена сметка не влиза; сметка без доказателство спира цялата история', () => {
    const off = buildHistory({ dates, nowIso: '2026-12-13', today: '2026-12-13', banks: [{ ...bank, включен: false }], items: [nik] });
    expect(off.месеци[4].сума).toBe(20000);
    const unproven = buildHistory({ dates, nowIso: '2026-12-13', today: '2026-12-13', banks: [{ ...bank, series: { ...bank.series, от: null } }] });
    expect(unproven.месеци.some(m => m.доказано)).toBe(false);
    expect(pace(unproven.месеци)).toBeNull();
  });

  it('темпо = среден ръст за последните 3 приключили месеца, без текущия', () => {
    const h = buildHistory({ dates, nowIso: '2026-12-13', today: '2026-12-13', banks: [bank], t212, items: [nik] });
    expect(pace(h.месеци)).toEqual({ на_месец: 6520.44, от: '2026-08-31', до: '2026-11-30', месеца: 3 });
  });

  it('прогноза към срока: 104 406,96 + 15 000/мес. до 30.06.2028', () => {
    const p = projection({ total: 104406.96, темпо: { на_месец: 15000 }, цел: { сума: 400243.2, срок: '2028-06-30' }, now: NOW });
    // 564,5 дни (от 13.12 по обед) = 18,55 месеца
    expect(p.към_срока).toBe(382599.98);
    expect(p.разлика).toBe(-17643.22);
    expect(p.стига).toBe(false);
    expect(p.разлика_нето).toBeUndefined();
    // ДДС-то се връща след акта → след това са нужни нетните 333 536
    const n = projection({ total: 104406.96, темпо: { на_месец: 15000 }, now: NOW,
      цел: { сума: 400243.2, ддс_обратно: 66707.2, нето: 333536, срок: '2028-06-30' } });
    expect(n.разлика).toBe(-17643.22);
    expect(n.разлика_нето).toBe(49063.98);
    expect(n.стига_нето).toBe(true);
    expect(projection({ total: 1, темпо: null, цел: { сума: 1, срок: '2028-06-30' }, now: NOW })).toBeNull();
  });
});

describe('от базата', () => {
  it('сметка с извлечения: доказано от началното салдо, сборът по месеци', () => {
    const db = new Database(':memory:');
    const log = console.log; console.log = () => {};
    try { runTenantMigrations(db); } finally { console.log = log; }
    const ses = db.prepare(`INSERT INTO import_sessions (filename, tx_count, account_iban, account_scope, account_currency,
        opening_balance, closing_balance, period_from, period_to, month_from, month_to)
        VALUES (?, 0, 'BG34PRCB92301040957901', 'personal', 'EUR', ?, ?, ?, ?, ?, ?)`);
    const s1 = ses.run('a.pdf', 1000, 11000, '2026-10-01', '2026-10-31', '2026-10', '2026-10').lastInsertRowid;
    const s2 = ses.run('b.pdf', 11000, 19000, '2026-11-01', '2026-12-10', '2026-11', '2026-12').lastInsertRowid;
    const tx = db.prepare(`INSERT INTO transactions (session_id, дата, operation, сума, currency, контрагент, основание, месец)
        VALUES (?, ?, ?, ?, 'EUR', ?, ?, ?)`);
    tx.run(s1, '2026-10-05', 'Кт', 10000, 'ИНФИНИТА ООД', 'ЗАПЛАТА', '2026-10');
    tx.run(s2, '2026-11-05', 'Кт', 10000, 'ИНФИНИТА ООД', 'ЗАПЛАТА', '2026-11');
    tx.run(s2, '2026-11-20', 'Дт', 2000, 'МАГАЗИН', 'ПОКУПКА', '2026-11');

    const balances = computeAccountBalances(db, NOW);
    expect(balances.акаунти[0].balance).toBe(19000);
    const savings = buildSavings({ balances, now: NOW });
    const h = savingsHistory(db, { balances, savings, now: NOW, months: 3 });
    expect(h.месеци.map(m => [m.дата, m.сума, m.доказано])).toEqual([
      ['2026-09-30', 1000, true], ['2026-10-31', 11000, true], ['2026-11-30', 19000, true], ['2026-12-13', 19000, true]]);
    expect(h.проверки[0].проверки.every(c => c.разлика === 0)).toBe(true);
    expect(h.темпо).toEqual({ на_месец: 9000, от: '2026-09-30', до: '2026-11-30', месеца: 2 });
    db.close();
  });
});

describe('висящи и проверката срещу извлечението', () => {
  it('крайното салдо без висящите → началното и крайното съвпадат, историята е доказана', () => {
    const db = new Database(':memory:');
    const log = console.log; console.log = () => {};
    try { runTenantMigrations(db); } finally { console.log = log; }
    const IB = 'BG34PRCB92301040957901';
    const ses = db.prepare(`INSERT INTO import_sessions (filename, tx_count, account_iban, account_scope, account_currency,
        opening_balance, closing_balance, period_from, period_to, month_from) VALUES (?, 0, ?, 'personal', 'EUR', ?, ?, ?, ?, ?)`);
    const tx = db.prepare(`INSERT INTO transactions (session_id, дата, operation, сума, currency, контрагент, основание, месец)
        VALUES (?, ?, ?, ?, 'EUR', ?, ?, ?)`);
    const xlsx = ses.run('move.xlsx', IB, null, null, null, null, '2026-09').lastInsertRowid;
    tx.run(xlsx, '2026-10-05', 'Кт', 10000, 'ИНФИНИТА ООД', 'ЗАПЛАТА', '2026-10');
    tx.run(xlsx, '2026-11-20', 'Дт', 2000, 'МАГАЗИН', 'ПОКУПКА', '2026-11');
    const auth = tx.run(xlsx, '2026-12-12', 'Дт', 89.55, 'LIDL', 'Авторизация: ПОС Плащане 89.55', '2026-12').lastInsertRowid;
    // извлечение 01.09–13.12: 1 000 + 10 000 − 2 000 = 9 000 (авторизацията я няма)
    const pdf = ses.run('statement.pdf', IB, 1000, 9000, '2026-09-01', '2026-12-13', '2026-09').lastInsertRowid;

    const run = () => {
      const balances = computeAccountBalances(db, NOW);
      return { balances, h: savingsHistory(db, { balances, savings: buildSavings({ balances, now: NOW }), now: NOW, months: 3 }) };
    };
    let { balances, h } = run();
    expect(balances.акаунти[0].balance).toBe(9000);                 // без списъка — надценено
    expect(h.проверки[0].проверки.find(c => c.дата === '2026-08-31').разлика).toBe(89.55);  // изчисленото е с 89,55 по-високо — като +54,40 на фирмената
    expect(h.доказано_от).toBe('2026-12-13');

    db.prepare('UPDATE import_sessions SET pending_json = ? WHERE id = ?').run(JSON.stringify([auth]), pdf);
    ({ balances, h } = run());
    expect(balances.акаунти[0].balance).toBe(8910.45);
    expect(h.проверки[0].проверки.every(c => c.разлика === 0)).toBe(true);
    expect(h.доказано_от).toBe('2026-08-31');
    expect(h.месеци.map(m => m.сума)).toEqual([1000, 11000, 9000, 8910.45]);
    db.close();
  });
});
