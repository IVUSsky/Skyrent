// Пазарни сигнали — критериите за готовност от заданието (11.12.2026).
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const { loadConfig, CONFIG_PATH } = require('./config');
const { computeSignals } = require('./signals');
const store = require('./store');
const { changesToNotify, stateOf } = require('./notify');
const { annuity, loanProjection, nextReset } = require('./loans');
const { _test: F } = require('./fetchers');
const ms = require('./index');
const { buildReportHtml } = require('./report');

function freshDb() {
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE users (id INTEGER PRIMARY KEY, role TEXT, email TEXT);
    CREATE TABLE notifications (id INTEGER PRIMARY KEY, recipient_type TEXT, recipient_user_id INTEGER, kind TEXT,
      title TEXT, body TEXT, link TEXT, ref_type TEXT, ref_id INTEGER);`);
  store.ensureMarketTables(db);
  return db;
}
const seriesFromSeed = () => {
  const out = Object.fromEntries(store.SERIES.map(s => [s, []]));
  for (const r of store.seedRows()) out[r.series].push({ ...r, source: 'seed' });
  return out;
};

describe('началните данни дават цветовете от таблицата в раздел 4', () => {
  const r = computeSignals(seriesFromSeed(), loadConfig());
  it('EURIBOR 3,105% → жълто, +1,00 пункта от януари', () => {
    expect(r.signals.euribor_6m).toMatchObject({ value: 3.105, period: '2026-12-10', base: 2.105, change: 1, color: 'amber' });
  });
  it('кредити €767,1 млн. (юни 2026) → +17,5% → зелено', () => {
    expect(r.signals.housing_loans).toMatchObject({ value: 767.1, period: '2026-06', prev: 652.6, change_pct: 17.5, color: 'green' });
  });
  it('безработица 3,2% (Q1 2026) → −0,7 пункта → зелено', () => {
    expect(r.signals.unemployment).toMatchObject({ value: 3.2, period: '2026-Q1', prev: 3.9, change: -0.7, color: 'green' });
  });
  it('индекс: няма червени, един жълт → нормален режим', () => {
    expect(r.red_count).toBe(0);
    expect(r.amber_count).toBe(1);
    expect(r.index.regime).toBe('normal');
    expect(r.index.conclusion).toBe('Няма червени сигнали, един жълт. Пазарът е стабилен, но лихвата расте.');
  });
});

describe('праговете идват от YAML', () => {
  it('файлът в репото съдържа праговете от заданието', () => {
    const c = loadConfig();
    expect(c.euribor_6m).toEqual({ amber: 3.0, red: 3.5 });
    expect(c.housing_loans).toEqual({ amber: 0, red: -15 });
    expect(c.unemployment).toEqual({ red_level: 4.5, red_yoy_change: 1.0, amber_yoy_change: 0.0 });
    expect(c.rule.pause_if_red_count_gte).toBe(2);
    expect(c.loans[0]).toMatchObject({ name: 'Пощенска банка (обединен)', principal_eur: 570000, current_rate: 2.27, margin: null });
  });
  it('друг праг във файла сменя цвета без промяна в кода', () => {
    const tmp = path.join(os.tmpdir(), `ms_${process.pid}.yaml`);
    fs.writeFileSync(tmp, fs.readFileSync(CONFIG_PATH, 'utf8').replace('red: 3.5', 'red: 3.1'));
    try {
      expect(computeSignals(seriesFromSeed(), loadConfig(tmp)).signals.euribor_6m.color).toBe('red');
    } finally { fs.unlinkSync(tmp); }
  });
  it('нечислов праг → ясна грешка', () => {
    const tmp = path.join(os.tmpdir(), `ms_bad_${process.pid}.yaml`);
    fs.writeFileSync(tmp, 'euribor_6m:\n  amber: x\n  red: 3.5\n');
    try { expect(() => loadConfig(tmp)).toThrow(/euribor_6m.amber/); } finally { fs.unlinkSync(tmp); }
  });
});

describe('правилото и граничните случаи', () => {
  const cfg = loadConfig();
  const S = (over) => ({ ...seriesFromSeed(), ...over });
  it('няма същия месец година по-рано → жълто, „няма данни за сравнение"', () => {
    const s = S({ housing_loans: [{ period: '2026-07', value: 700, extra: 2.4 }] });
    expect(computeSignals(s, cfg).signals.housing_loans).toMatchObject({ color: 'amber', note: 'няма данни за сравнение' });
  });
  it('спад с над 15% → червено; безработица 4,6% → червено → 2 червени = пауза', () => {
    const s = S({
      housing_loans: [{ period: '2025-06', value: 652.6 }, { period: '2026-06', value: 540 }],
      unemployment_bg: [{ period: '2025-Q3', value: 3.4 }, { period: '2026-Q3', value: 4.6 }],
    });
    const r = computeSignals(s, cfg);
    expect(r.signals.housing_loans.color).toBe('red');
    expect(r.signals.unemployment.color).toBe('red');
    expect(r.index).toMatchObject({ regime: 'pause', label: 'Пауза на покупките' });
  });
  it('един червен → само сделки далеч под пазара', () => {
    const s = S({ euribor_6m: [{ period: '2026-01-02', value: 2.1 }, { period: '2026-12-10', value: 3.6 }] });
    expect(computeSignals(s, cfg).index.regime).toBe('caution');
  });
  it('безработица без промяна (0,0) е зелено, ръст 0,1 — жълто, ръст 1,1 — червено', () => {
    const u = (a, b) => computeSignals(S({ unemployment_bg: [{ period: '2025-Q2', value: a }, { period: '2026-Q2', value: b }] }), cfg).signals.unemployment.color;
    expect(u(3.6, 3.6)).toBe('green');
    expect(u(3.6, 3.7)).toBe('amber');
    expect(u(3.0, 4.1)).toBe('red');
  });
});

describe('известие само при смяна на цвета', () => {
  const st = (e, l, u, p = '2026-12-10') => ({ colors: { euribor_6m: e, housing_loans: l, unemployment: u }, euribor_period: p });
  const dec = new Date(2026, 11, 11);
  it('първото изпълнение само запомня', () => expect(changesToNotify(null, st('amber', 'green', 'green'), dec)).toEqual([]));
  it('същите цветове → нищо', () => expect(changesToNotify(st('amber', 'green', 'green'), st('amber', 'green', 'green', '2026-12-17'), dec)).toEqual([]));
  it('смяна → едно съобщение за сигнала', () => {
    expect(changesToNotify(st('amber', 'green', 'green'), st('red', 'green', 'green'), dec))
      .toEqual(['EURIBOR 6M: 🟡 жълто → 🔴 червено']);
  });
  it('нов EURIBOR на 1–15 януари → известие, на 16 януари → не', () => {
    const prev = st('amber', 'green', 'green', '2026-12-31'), cur = st('amber', 'green', 'green', '2027-01-05');
    expect(changesToNotify(prev, cur, new Date(2027, 0, 12))).toHaveLength(1);
    expect(changesToNotify(prev, cur, new Date(2027, 0, 16))).toHaveLength(0);
  });
  it('с базата: известие веднъж при промяна, после тишина', async () => {
    const db = freshDb();
    const sent = [];
    const send = async (_db, subject) => { sent.push(subject); return 1; };
    expect((await ms.checkAndNotify(db, { send })).reasons).toEqual([]);         // запомня
    store.upsertManual(db, { series: 'euribor_6m', period: '2026-12-11', value: 3.6 });
    expect((await ms.checkAndNotify(db, { send })).reasons).toHaveLength(1);    // жълто → червено
    expect((await ms.checkAndNotify(db, { send })).reasons).toEqual([]);         // без промяна
    expect(sent).toEqual(['📡 Пазарни сигнали: Внимание']);
    expect(db.prepare("SELECT COUNT(*) n FROM notifications WHERE kind='market_signals'").get().n).toBe(1);
  });
});

describe('сваляне', () => {
  it('ECB CSV със запетаи в кавички', () => {
    const csv = 'KEY,TIME_PERIOD,OBS_VALUE,TITLE\nFM.X,2026-10,2.9746818,"Euribor 6-month - Historical close, average"\nFM.X,2026-11,3.032619,"a, b"\n';
    expect(F.parseEcbCsv(csv)).toEqual({ '2026-10': 2.9746818, '2026-11': 3.032619 });
    expect(F.euriborRows({ '2026-11': 3.032619, '2026-02': 2.1435 })).toEqual([
      { series: 'euribor_6m', period: '2026-11-30', value: 3.033, extra: null },
      { series: 'euribor_6m', period: '2026-02-28', value: 2.144, extra: null },
    ]);
  });
  it('лева + евро дават числата на БНБ (реалните стойности от ECB MIR)', () => {
    const rows = F.combineLoans({
      volBgn: { '2025-06': 1237, '2025-01': 802 }, volEur: { '2025-06': 19.94, '2025-01': 11.25, '2026-06': 768.56 },
      rateBgn: { '2025-06': 2.43, '2025-01': 2.51 }, rateEur: { '2025-06': 2.85, '2025-01': 2.86, '2026-06': 2.41 },
    });
    // БНБ: 2025-01 421,4 / 2,52; 2025-06 652,6 / 2,44 (разликата 0,1–0,2 млн. е закръгляне)
    expect(rows).toEqual([
      { series: 'housing_loans', period: '2025-01', value: 421.3, extra: 2.52 },
      { series: 'housing_loans', period: '2025-06', value: 652.4, extra: 2.44 },
      { series: 'housing_loans', period: '2026-06', value: 768.6, extra: 2.41 },
    ]);
  });
  it('Евростат JSON-stat', () => {
    const j = { dimension: { time: { category: { index: { '2025-Q1': 0, '2026-Q1': 1, '2026-Q4': 2 } } } }, value: { 0: 3.9, 1: 3.2 } };
    expect(F.parseEurostat(j)).toEqual({ '2025-Q1': 3.9, '2026-Q1': 3.2 });
  });
  it('refresh: автоматичното не презаписва ръчното; грешка в един източник не спира другите', async () => {
    const db = freshDb();
    store.upsertManual(db, { series: 'housing_loans', period: '2026-06', value: 700, extra: 2.4 });
    const fakeFetch = async (url) => {
      if (url.includes('eurostat')) return { ok: false, status: 503 };
      if (url.includes('/FM/')) return { ok: true, text: async () => 'TIME_PERIOD,OBS_VALUE\n2026-11,3.032619\n' };
      const vol = url.includes('.B.A.2250.EUR') ? '2026-06,768.56\n2026-07,665.52\n' : url.includes('.R.A.2250.EUR') ? '2026-06,2.41\n2026-07,2.43\n' : null;
      return vol ? { ok: true, text: async () => 'TIME_PERIOD,OBS_VALUE\n' + vol } : { ok: false, status: 404 };
    };
    const st = await ms.refresh(db, { fetchImpl: fakeFetch });
    expect(st.euribor.ok).toBe(true);
    expect(st.housing_loans.ok).toBe(true);
    expect(st.unemployment).toMatchObject({ ok: false, error: 'HTTP 503 от ec.europa.eu' });
    expect(st.prices_rents).toMatchObject({ ok: false });
    const s = store.readSeries(db);
    expect(s.housing_loans.find(r => r.period === '2026-06')).toMatchObject({ value: 700, source: 'manual' });
    expect(s.housing_loans.find(r => r.period === '2026-07')).toMatchObject({ value: 665.5, source: 'ecb_mir' });
    expect(s.euribor_6m.find(r => r.period === '2026-11-30')).toMatchObject({ value: 3.033, source: 'ecb_avg' });
  });
});

describe('кредитите', () => {
  it('анюитет: 100 000 € при 3% за 30 г. = 421,60 €', () => expect(annuity(100000, 3, 360)).toBeCloseTo(421.60, 2));
  it('без надбавка → не се смята, казва какво липсва + предупреждение за 2,27% под EURIBOR', () => {
    const p = loanProjection(loadConfig().loans[0], 3.105, new Date(2026, 11, 11));
    expect(p.missing).toEqual(['надбавка (margin)', 'оставащ срок (term_years)']);
    expect(p.new_payment).toBeUndefined();
    expect(p.warning).toMatch(/под EURIBOR/);
    expect(p.next_reset).toBe('2027-01-15');
  });
  it('с надбавка, под и таван', () => {
    const base = { name: 'X', principal_eur: 100000, current_rate: 3, margin: 1, floor: null, cap: 3.8, term_years: 30, reset_dates: ['01-15'] };
    const p = loanProjection(base, 3.105, new Date(2026, 11, 11));
    expect(p.new_rate).toBe(3.8);
    expect(p.current_payment).toBe(421.6);
    expect(p.difference).toBeCloseTo(p.new_payment - 421.6, 2);
    expect(loanProjection({ ...base, cap: null, floor: 4.5 }, 3.105).new_rate).toBe(4.5);
  });
  it('следващо преизчисляване', () => expect(nextReset(['01-15', '07-15'], new Date(2027, 0, 16))).toBe('2027-07-15'));
});

it('отчетът има таблица, извод и 3 графики', () => {
  const db = freshDb();
  const html = buildReportHtml(ms.evaluate(db, { today: new Date(2026, 11, 11) }), { date: '2026-12-11' });
  expect((html.match(/<svg /g) || []).length).toBe(3);
  expect(html).toContain('Нормален режим');
  expect(html).toContain('Няма червени сигнали, един жълт.');
  expect(html).toContain('🟡 жълто');
});

it('ръчна стойност: проверка на формата', () => {
  expect(store.validateManual({ series: 'euribor_6m', period: '2026-12', value: 3 })).toMatch(/ГГГГ-ММ-ДД/);
  expect(store.validateManual({ series: 'unemployment_bg', period: 'Q3 2026', value: 3.2 })).toBeNull();
  expect(store.validateManual({ series: 'x', period: '2026-12-01', value: 3 })).toMatch(/Непознат/);
  expect(store.validateManual({ series: 'housing_loans', period: '2026-07', value: 'abc' })).toMatch(/число/);
  expect(store.validateManual({ series: 'market_yield', period: 'Q4 2026', value: 4.5 })).toBeNull();
  expect(store.validateManual({ series: 'rents_bg', period: '2026-Q3', value: 6 })).toMatch(/ГГГГ-ММ/);
  expect(stateOf(ms.evaluate(freshDb())).colors).toEqual({ euribor_6m: 'amber', housing_loans: 'green', unemployment: 'green', spread: 'grey', portfolio: 'grey' });
});
