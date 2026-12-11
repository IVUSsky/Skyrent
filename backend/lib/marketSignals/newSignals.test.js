// Точки 1–3 от 11.12.2026: доходност − лихва, нашият портфейл, кредитите по 3 месеца.
const Database = require('better-sqlite3');
const { loadConfig, normalize } = require('./config');
const { computeSignals, loansSignal, spreadSignal, portfolioSignal, marketTrend } = require('./signals');
const { portfolioStats } = require('./portfolio');
const store = require('./store');
const { _test: F } = require('./fetchers');
const { stateOf, changesToNotify } = require('./notify');
const { buildReportHtml } = require('./report');
const ms = require('./index');

const cfg = loadConfig();
const empty = () => Object.fromEntries(store.SERIES.map(s => [s, []]));
const L = (pairs) => pairs.map(([period, value, extra = null]) => ({ period, value, extra }));

describe('3. кредитите — сбор за 3 месеца', () => {
  // реалните стойности от ECB MIR (авг–окт 2025 и 2026)
  const rows = L([['2025-08', 611.0], ['2025-09', 573.7], ['2025-10', 676.9], ['2026-08', 620.1], ['2026-09', 646.6], ['2026-10', 675.3, 2.43]]);
  it('окт 2026: един месец −0,2% (жълто), три месеца нагоре → зелено', () => {
    const s = loansSignal(rows, cfg.housing_loans);
    expect(s).toMatchObject({ basis: '3m', window_from: '2026-08', window_to: '2026-10', month_change_pct: -0.2, color: 'green' });
    expect(s.change_pct).toBeCloseTo((620.1 + 646.6 + 675.3) / (611.0 + 573.7 + 676.9) * 100 - 100, 1);
  });
  it('липсва месец → само последният месец', () => {
    const s = loansSignal(rows.filter(r => r.period !== '2025-09'), cfg.housing_loans);
    expect(s).toMatchObject({ basis: '1m', change_pct: -0.2, color: 'amber' });
  });
  it('спад над 15% за трите месеца → червено', () => {
    const s = loansSignal(L([['2025-01', 100], ['2025-02', 100], ['2025-03', 100], ['2026-01', 80], ['2026-02', 85], ['2026-03', 90]]), cfg.housing_loans);
    expect(s).toMatchObject({ basis: '3m', change_pct: -15, color: 'amber' });   // точно −15 не е под −15
    expect(loansSignal(L([['2025-01', 100], ['2025-02', 100], ['2025-03', 100], ['2026-01', 80], ['2026-02', 80], ['2026-03', 90]]), cfg.housing_loans).color).toBe('red');
  });
});

describe('1. доходност − лихва', () => {
  const series = () => ({ ...empty(), housing_loans: L([['2026-09', 646.6, 2.45], ['2026-10', 675.3, 2.43]]) });
  it('доходността на портфейла минус средната лихва по нови кредити', () => {
    const s = spreadSignal(series(), cfg.spread, { yield_market: 4.56, yield_n: 30 });
    expect(s).toMatchObject({ value: 2.13, yield: 4.56, yield_source: 'portfolio', yield_n: 30, financing_rate: 2.43, financing_period: '2026-10', color: 'green' });
  });
  it('прагове: под 2 → жълто, под 0 → червено', () => {
    expect(spreadSignal(series(), cfg.spread, { yield_market: 4.0 }).color).toBe('amber');
    expect(spreadSignal(series(), cfg.spread, { yield_market: 2.4 }).color).toBe('red');
  });
  it('ръчната пазарна доходност е с предимство', () => {
    const s = spreadSignal({ ...series(), market_yield: L([['2026-Q3', 5.1], ['2026-Q4', 4.0]]) }, cfg.spread, { yield_market: 9 });
    expect(s).toMatchObject({ yield: 4.0, yield_source: 'manual', yield_period: '2026-Q4', value: 1.57, color: 'amber' });
  });
  it('лихва от YAML вместо пазарната', () => {
    const t = normalize({ ...require('js-yaml').load(require('fs').readFileSync(require('./config').CONFIG_PATH, 'utf8')), spread: { financing: 3.5 } }).spread;
    expect(t).toEqual({ amber: 2, red: 0, financing: 3.5 });
    expect(spreadSignal(series(), t, { yield_market: 4.56 })).toMatchObject({ financing_rate: 3.5, financing_source: 'config', value: 1.06, color: 'amber' });
  });
  it('без доходност → сиво, не се брои', () => {
    expect(spreadSignal(series(), cfg.spread, null)).toMatchObject({ color: 'grey', value: null });
  });
  it('тенденция: цени +15,5%, наеми +6,7% → доходността −7,6% годишно', () => {
    const t = marketTrend({ ...empty(), house_prices_bg: L([['2026-Q1', 14.8], ['2026-Q2', 15.5]]), rents_bg: L([['2026-09', 7.6], ['2026-10', 6.7]]) });
    expect(t).toEqual({ price_yoy: 15.5, price_period: '2026-Q2', rent_yoy: 6.7, rent_period: '2026-10', yield_change_pct: -7.6 });
  });
  it('Евростат: месеците като 2026M10 се нормализират', () => {
    expect(F.pricesRentsRows({ '2026-Q2': 15.5 }, { '2026M10': 6.7, '2026-09': 7.6 })).toEqual([
      { series: 'house_prices_bg', period: '2026-Q2', value: 15.5, extra: null },
      { series: 'rents_bg', period: '2026-10', value: 6.7, extra: null },
      { series: 'rents_bg', period: '2026-09', value: 7.6, extra: null },
    ]);
  });
});

function portfolioDb() {
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE properties (id INTEGER PRIMARY KEY, "статус" TEXT, "наем" REAL, market_val REAL, lifecycle_stage TEXT);
    CREATE TABLE contracts (id INTEGER PRIMARY KEY, property_id INTEGER, kind TEXT, status TEXT, start_date TEXT, end_date TEXT,
      terminated_at TEXT, monthly_rent REAL, currency TEXT);
    CREATE TABLE rent_invoices (id INTEGER PRIMARY KEY, type TEXT, product TEXT, month TEXT, paid_at TEXT, total REAL);
    CREATE TABLE loans (id INTEGER PRIMARY KEY, "вноска" REAL, currency TEXT);`);
  const p = db.prepare('INSERT INTO properties (id, "статус", "наем", market_val, lifecycle_stage) VALUES (?,?,?,?,?)');
  p.run(1, '✅', 600, 150000, 'active');
  p.run(2, '✅', 400, 100000, 'active');
  p.run(3, '❌', 0, 90000, 'active');
  p.run(4, '✅', 500, 0, 'active');                 // без оценка — не влиза в доходността
  p.run(5, '❌', 0, 200000, 'pre_construction');    // не е активен
  const c = db.prepare('INSERT INTO contracts (property_id, kind, status, start_date, end_date, terminated_at, monthly_rent, currency) VALUES (?,?,?,?,?,?,?,?)');
  c.run(1, 'наем', 'terminated', '2025-01-01', '2026-01-01', '2026-06-30 10:00:00', 1000, 'BGN');   // 1000 лв ≈ 511,29 €
  c.run(1, 'наем', 'active', '2026-07-20', '2027-07-20', null, 600, 'EUR');                          // 20 дни празен, +17,3%
  c.run(2, 'наем', 'active', '2025-03-01', '2026-03-01', null, 420, 'EUR');
  c.run(2, 'наем', 'active', '2026-03-01', '2027-03-01', null, 400, 'EUR');                          // подновяване — не се брои
  c.run(4, 'наем', 'terminated', '2024-01-01', '2025-01-01', '2025-01-01', 500, 'EUR');
  c.run(4, 'наем', 'active', '2025-02-15', '2026-02-15', null, 500, 'EUR');                          // преди 12 месеца — не се брои
  c.run(4, 'интернет', 'active', '2026-08-01', null, null, 20, 'EUR');                               // интернет — не се брои
  const i = db.prepare('INSERT INTO rent_invoices (type, product, month, paid_at, total) VALUES (?,?,?,?,?)');
  i.run('invoice', 'наем', '2026-11', null, 600);    // просрочен
  i.run('invoice', 'наем', '2026-12', null, 600);    // текущ месец — още не е просрочен
  i.run('invoice', 'наем', '2026-10', '2026-10-05', 600);
  i.run('invoice', 'депозит', '2026-10', null, 900); // не е наем
  i.run('credit_note', 'наем', '2026-09', null, -100);
  db.prepare('INSERT INTO loans ("вноска", currency) VALUES (?,?)').run(500, 'EUR');
  db.prepare('INSERT INTO loans ("вноска", currency) VALUES (?,?)').run(391.166, 'BGN');           // = 200 €
  return db;
}

describe('2. нашият портфейл', () => {
  const today = new Date(2026, 11, 11);
  it('показателите от базата на Skyrent', () => {
    const p = portfolioStats(portfolioDb(), today);
    expect(p).toMatchObject({
      active: 4, let: 3, occupancy_pct: 75, rent_roll: 1500, debt_service: 700, dscr: 2.14,
      yield_market: 4.8, yield_n: 2,        // (600 + 400) × 12 / 250 000
      relets: { n: 1, avg_days: 20, avg_rent_change_pct: 17.3 },
      overdue: { count: 1, amount: 600, pct: 40 },
    });
  });
  it('цвят = най-лошият показател; изводът казва защо', () => {
    const s = portfolioSignal(portfolioStats(portfolioDb(), today), cfg.portfolio);
    expect(s.color).toBe('red');
    expect(s.drivers).toEqual(['заетостта е ниска', 'има просрочени наеми']);
    const r = computeSignals(empty(), cfg, { portfolio: portfolioStats(portfolioDb(), today) });
    expect(r.signals.portfolio.color).toBe('red');
    expect(r.index.conclusion).toMatch(/в портфейла: заетостта е ниска, има просрочени наеми/);
  });
  it('без таблици (друга база) → сиво, не се брои', () => {
    expect(portfolioStats(new Database(':memory:'), today)).toBeNull();
    expect(portfolioSignal(null, cfg.portfolio).color).toBe('grey');
  });
  it('всичко в норма → зелено', () => {
    const s = portfolioSignal({ occupancy_pct: 95, dscr: 2.4, relets: { n: 3, avg_days: 3, avg_rent_change_pct: 3.6 }, overdue: { count: 0, amount: 0, pct: 0 } }, cfg.portfolio);
    expect(s).toMatchObject({ color: 'green', drivers: [], note: null });
  });
});

describe('индексът с петте сигнала', () => {
  it('два червени (доходност и портфейл) → пауза', () => {
    const series = { ...empty(), housing_loans: L([['2026-10', 675.3, 4.5]]) };
    const r = computeSignals(series, cfg, { portfolio: { ...portfolioStats(portfolioDb(), new Date(2026, 11, 11)), yield_market: 4.0 } });
    expect(r.signals.spread.color).toBe('red');
    expect(r.red_count).toBe(2);
    expect(r.index.regime).toBe('pause');
  });
  it('известие за новите сигнали; липсващ стар цвят (след качване) не известява', () => {
    const prev = { colors: { euribor_6m: 'amber', housing_loans: 'green', unemployment: 'green' } };
    const cur = { colors: { ...prev.colors, spread: 'green', portfolio: 'amber' } };
    expect(changesToNotify(prev, cur)).toEqual([]);
    expect(changesToNotify(cur, { colors: { ...cur.colors, portfolio: 'red' } })).toEqual(['Нашият портфейл: 🟡 жълто → 🔴 червено']);
  });
  it('с базата: evaluate чете портфейла, отчетът показва петте реда и пак 3 графики', () => {
    const db = portfolioDb();
    db.exec(`CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);`);
    store.ensureMarketTables(db);
    store.upsertAuto(db, [{ series: 'house_prices_bg', period: '2026-Q2', value: 15.5 }, { series: 'rents_bg', period: '2026-10', value: 6.7 }], 'eurostat');
    const r = ms.evaluate(db, { today: new Date(2026, 11, 11) });
    expect(Object.keys(stateOf(r).colors)).toEqual(['euribor_6m', 'housing_loans', 'unemployment', 'spread', 'portfolio']);
    expect(r.thresholds.spread).toEqual({ amber: 2, red: 0, financing: 'market' });
    const html = buildReportHtml(r, { date: '2026-12-11' });
    expect(html).toContain('Доходност − лихва');
    expect(html).toContain('Нашият портфейл');
    expect(html).toContain('наемната доходност се променя с −7,6% годишно');
    expect((html.match(/<svg /g) || []).length).toBe(3);
  });
});
