// Личен бюджет: всичко в евро, капиталът отделно от разходите, наемът в брой
// влиза в дохода.
//
// Повод (13.12.2026): сумите се събираха сурово — юнската заплата, записана
// като 29 764 лв, се броеше за 29 764 €; вноските по кредити стояха в
// разходите; наемите в брой по личните имоти ги нямаше никъде.
const Database = require('better-sqlite3');
const { runTenantMigrations } = require('../db/migrations');
const { personalSummary, personalTimeline } = require('./personalSummary');

let db;
beforeEach(() => {
  db = new Database(':memory:');
  db.pragma('foreign_keys = OFF'); // както на org връзките (db/db.js openDb)
  const log = console.log;
  console.log = () => {};
  try { runTenantMigrations(db); } finally { console.log = log; }
});
afterEach(() => db.close());

const income = (дата, тип, сума, валута = 'EUR') =>
  db.prepare('INSERT INTO personal_income (дата, тип, сума, валута) VALUES (?, ?, ?, ?)').run(дата, тип, сума, валута);
const tx = (o) => db.prepare(`INSERT INTO transactions (session_id, дата, сума, operation, категория, property_id, месец, currency, scope)
  VALUES (@session_id, @дата, @сума, @operation, @категория, @property_id, @месец, @currency, @scope)`).run({
  session_id: 1, property_id: null, currency: 'EUR', scope: 'personal', ...o, месец: o.дата.slice(0, 7),
});
const nov = { from: '2026-11-01', to: '2026-11-30', label: '2026-11' };

describe('доходи', () => {
  it('заплата в лева се брои в евро', () => {
    income('2025-06-10', 'заплата', 1955.83, 'BGN');
    const s = personalSummary(db, { from: '2025-06-01', to: '2025-06-30', label: '2025-06' });
    expect(s.доход_общо).toBe(1000);
    expect(s.доход_по_тип[0]).toMatchObject({ тип: 'заплата', валута: 'EUR', total: 1000 });
  });

  it('наем в брой по личен имот (без импорт сесия, rent_channel=cash) влиза в дохода', () => {
    db.prepare("INSERT INTO properties (id, адрес, rent_channel) VALUES (5, 'Личен имот', 'cash'), (6, 'Фирмен имот', 'this')").run();
    tx({ session_id: null, дата: '2026-11-03', сума: 400, operation: 'Кт', категория: 'наем', property_id: 5, scope: 'business' });
    tx({ session_id: null, дата: '2026-11-03', сума: 900, operation: 'Кт', категория: 'наем', property_id: 6, scope: 'business' });
    const s = personalSummary(db, nov);
    expect(s.доход_по_тип).toEqual([{ тип: 'наем_брой', валута: 'EUR', total: 400, count: 1 }]);
  });
});

describe('изходящи', () => {
  it('вноските по кредити са капитал, а не разход; получен кредит е неутрален', () => {
    income('2026-11-10', 'заплата', 6000);
    tx({ дата: '2026-11-05', сума: 300, operation: 'Дт', категория: 'храна' });
    tx({ дата: '2026-11-15', сума: 1260, operation: 'Дт', категория: 'вноска' });
    tx({ дата: '2026-11-20', сума: 5000, operation: 'Дт', категория: 'кредит_получен' });
    const s = personalSummary(db, nov);
    expect(s.разходи_общо).toBe(300);
    expect(s.капитал_общо).toBe(1260);
    expect(s.вноски_общо).toBe(1260);
    expect(s.неутрален_общо).toBe(5000);
    expect(s.нетен_cashflow).toBe(5700);
    expect(s.реално_свободно).toBe(4440);
  });

  it('фирмените движения и приходите по личната сметка не са разход', () => {
    tx({ дата: '2026-11-05', сума: 700, operation: 'Дт', категория: 'разход', scope: 'business' });
    tx({ дата: '2026-11-06', сума: 50, operation: 'Кт', категория: 'друго' });
    expect(personalSummary(db, nov).разходи_общо).toBe(0);
  });
});

describe('графиката', () => {
  it('точка на месец: нетно = доход − разход, след_вноски вади и вноските', () => {
    income('2026-11-10', 'заплата', 6000);
    tx({ дата: '2026-11-05', сума: 300, operation: 'Дт', категория: 'храна' });
    tx({ дата: '2026-11-15', сума: 1260, operation: 'Дт', категория: 'вноска' });
    const pts = personalTimeline(db, 2, new Date(2026, 11, 13));
    expect(pts.map(p => p.месец)).toEqual(['2026-11', '2026-12']);
    expect(pts[0]).toEqual({ месец: '2026-11', доход: 6000, разход: 300, вноски: 1260, нетно: 5700, след_вноски: 4440 });
    expect(pts[1]).toMatchObject({ доход: 0, разход: 0, нетно: 0 });
  });
});
