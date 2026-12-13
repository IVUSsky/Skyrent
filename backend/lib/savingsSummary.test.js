// Събрани пари срещу остатъка (Симеоновско 12). Числата са от ПРОД към 13.12.2026.
const Database = require('better-sqlite3');
const express = require('express');
const http = require('http');
const { runTenantMigrations } = require('../db/migrations');
const { buildSavings, bankLabel, monthsUntil } = require('./savingsSummary');

const BALANCES = { акаунти: [
  { iban: 'BG34PRCB92301040957901', scope: 'personal', balance: 37583.39, as_of: '2026-12-13', opening_source: 'statement_closing' },
  { iban: 'BG75PRCB92301053911901', scope: 'business', balance: 26457.27, as_of: '2026-12-13', opening_source: 'statement_closing' },
  { iban: 'BG11UNCR70001520361576', scope: 'personal', balance: 16.26, opening_as_of: '2026-06-02', opening_source: 'manual' },
] };
const WEALTH = { t212: { обща_стойност: 20350.04, източник: 'live' }, злато: { текуща_стойност: 13923.36 },
  сребро: { текуща_стойност: 33860.33 }, болгар: { текуща_стойност: 6883.81 } };
const SIMEONOVO = [
  { id: 34, адрес: 'ап.B71, Симеоновско 12', purchase_balance_due: 164640, purchase_balance_due_date: '2028-06-30' },
  { id: 35, адрес: 'ап.B81, Симеоновско 12', purchase_balance_due: 168403.2, purchase_balance_due_date: '2028-06-30' },
  { id: 36, адрес: 'ПМ 13, Симеоновско 12', purchase_balance_due: 33600, purchase_balance_due_date: '2028-06-30' },
  { id: 37, адрес: 'ПМ 14, Симеоновско 12', purchase_balance_due: 33600, purchase_balance_due_date: '2028-06-30' },
];
const NOW = new Date('2026-12-13T12:00:00Z');
const NIKOLETA = { id: 1, име: 'Trading 212 — Николета', сума: 20000, към_дата: '2026-09-23', бележка: '', включен: 1 };

describe('събрани пари', () => {
  it('банки + Trading 212 + ръчен ред = 104 406,96; металите отделно', () => {
    const s = buildSavings({ balances: BALANCES, wealth: WEALTH, items: [NIKOLETA], properties: SIMEONOVO, now: NOW });
    expect(s.общо).toBe(104406.96);
    expect(s.редове.map(r => r.ключ)).toEqual([
      'bank:BG34PRCB92301040957901', 'bank:BG75PRCB92301053911901', 'bank:BG11UNCR70001520361576', 't212', 'item:1']);
    expect(s.отделно).toEqual({ злато: 13923.36, сребро: 33860.33, болгар: 6883.81, общо: 54667.5 });
  });

  it('цел: остатъкът по Симеоновско 12, 18 месеца до 30.06.2028', () => {
    const s = buildSavings({ balances: BALANCES, wealth: WEALTH, items: [NIKOLETA], properties: SIMEONOVO, now: NOW });
    expect(s.цел).toMatchObject({ име: 'Симеоновско 12', сума: 400243.2, срок: '2028-06-30', месеци: 18 });
    expect(s.цел.остава).toBe(295836.24);
    expect(s.цел.нужно_месечно).toBe(16435.35);
    expect(s.цел.покрито_pct).toBe(26.1);
    // без отметка „ДДС се възстановява" — няма нетна цел
    expect(s.цел.ддс_обратно).toBe(0);
  });

  it('ДДС-то се връща след акта: 400 243,20 с ДДС → 333 536 нетно', () => {
    const props = SIMEONOVO.map(p => ({ ...p, cost_vat_recovered: 1 }));
    const s = buildSavings({ balances: BALANCES, wealth: WEALTH, items: [NIKOLETA], properties: props, now: NOW });
    expect(s.цел.сума).toBe(400243.2);
    expect(s.цел.ддс_обратно).toBe(66707.2);
    expect(s.цел.нето).toBe(333536);
    expect(s.цел.остава_нето).toBe(229129.04);
    // на деня на акта се плаща пълната сума — „Остават" и „Нужни на месец" са по нея
    expect(s.цел.остава).toBe(295836.24);
  });

  it('изключена сметка (фирмената) и изключен ръчен ред не влизат в сумата', () => {
    const s = buildSavings({ balances: BALANCES, wealth: WEALTH, items: [{ ...NIKOLETA, включен: 0 }],
      exclude: ['bank:BG75PRCB92301053911901'], properties: SIMEONOVO, now: NOW });
    expect(s.общо).toBe(57949.69);
    expect(s.редове.find(r => r.ключ === 'bank:BG75PRCB92301053911901').включен).toBe(false);
  });

  it('сметка без известно салдо се показва, но не се брои', () => {
    const s = buildSavings({ balances: { акаунти: [{ iban: 'BG00TEST', scope: 'personal', balance: null }] }, now: NOW });
    expect(s.редове[0]).toMatchObject({ сума: null, включен: false });
    expect(s.общо).toBe(0);
  });

  it('без връзка с Trading 212 и без имоти с остатък → без тези части', () => {
    const s = buildSavings({ balances: BALANCES, wealth: null, now: NOW });
    expect(s.редове.some(r => r.ключ === 't212')).toBe(false);
    expect(s.отделно).toBeNull();
    expect(s.цел).toBeNull();
  });

  it('имена и месеци', () => {
    expect(bankLabel('BG34PRCB92301040957901', 'personal')).toBe('ProCredit •7901 (лична)');
    expect(bankLabel('BG25UNCR70001599003201', 'business')).toBe('УниКредит •3201 (фирмена)');
    expect(monthsUntil(NOW, '2028-06-30')).toBe(18);
    expect(monthsUntil(NOW, '2026-01-01')).toBe(0);
  });
});

describe('/api/personal/savings', () => {
  let db, server, base;
  beforeEach(async () => {
    db = new Database(':memory:');
    const log = console.log; console.log = () => {};
    try { runTenantMigrations(db); } finally { console.log = log; }
    const app = express(); app.use(express.json());
    app.use('/api/personal', require('../routes/personal')(db));
    server = http.createServer(app);
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${server.address().port}/api/personal`;
  });
  afterEach(async () => { await new Promise(r => server.close(r)); db.close(); });
  const call = (method, path, body) => fetch(base + path, { method, headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined }).then(r => r.json().then(j => ({ status: r.status, ...j })));

  it('ръчен ред: добавяне, ново салдо, изключване, триене', async () => {
    const a = await call('POST', '/savings/items', { име: 'Trading 212 — Николета', сума: '20 000,00', към_дата: '2026-09-23' });
    expect(a).toMatchObject({ status: 200, ok: true });
    let s = await call('GET', '/savings');
    expect(s.общо).toBe(20000);
    expect(s.редове[0]).toMatchObject({ име: 'Trading 212 — Николета', сума: 20000, към_дата: '2026-09-23', включен: true });

    await call('PUT', `/savings/items/${a.id}`, { сума: 20098.5 });
    s = await call('GET', '/savings');
    expect(s.общо).toBe(20098.5);
    expect(s.редове[0].към_дата).toBe(new Date().toISOString().slice(0, 10));

    await call('PUT', `/savings/items/${a.id}`, { включен: false });
    expect((await call('GET', '/savings')).общо).toBe(0);

    await call('DELETE', `/savings/items/${a.id}`);
    expect((await call('GET', '/savings')).редове).toHaveLength(0);
  });

  it('без име или със сума, която не е число → 400', async () => {
    expect((await call('POST', '/savings/items', { сума: 5 })).status).toBe(400);
    expect((await call('POST', '/savings/items', { име: 'X', сума: 'абв' })).status).toBe(400);
  });

  it('изключване на банкова сметка се помни', async () => {
    db.prepare(`INSERT INTO import_sessions (filename, tx_count, account_iban, account_scope, closing_balance, account_currency, period_to)
      VALUES ('x.pdf', 0, 'BG75PRCB92301053911901', 'business', 26457.27, 'EUR', '2026-12-13')`).run();
    expect((await call('GET', '/savings')).общо).toBe(26457.27);
    await call('POST', '/savings/include', { ключ: 'bank:BG75PRCB92301053911901', включен: false });
    expect((await call('GET', '/savings')).общо).toBe(0);
    await call('POST', '/savings/include', { ключ: 'bank:BG75PRCB92301053911901', включен: true });
    expect((await call('GET', '/savings')).общо).toBe(26457.27);
    expect((await call('POST', '/savings/include', { ключ: "x'; DROP", включен: false })).status).toBe(400);
  });

  it('целта идва от имотите в етап pre_construction', async () => {
    db.prepare(`INSERT INTO properties (адрес, lifecycle_stage, purchase_balance_due, purchase_balance_due_date, cost_vat_recovered) VALUES
      ('ап.B71, Симеоновско 12', 'pre_construction', 164640, '2028-06-30', 1),
      ('ап.B81, Симеоновско 12', 'pre_construction', 168403.2, '2028-06-30', 1)`).run();
    const s = await call('GET', '/savings');
    expect(s.цел).toMatchObject({ име: 'Симеоновско 12', сума: 333043.2, срок: '2028-06-30', ддс_обратно: 55507.2, нето: 277536 });
  });
});

describe('кога е качено', () => {
  it('банковият ред носи датата на последното качване', () => {
    const s = buildSavings({ balances: { акаунти: [{ iban: 'BG11UNCR70001520361576', scope: 'personal', balance: 50.61,
      as_of: '2026-07-28', opening_source: 'manual', last_import: '2026-12-13' }] }, now: NOW });
    expect(s.редове[0]).toMatchObject({ към_дата: '2026-07-28', качено: '2026-12-13' });
  });
});
