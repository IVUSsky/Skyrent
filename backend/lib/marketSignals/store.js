// Данните на пазарните сигнали — една таблица за всички редове.
//
//   euribor_6m        period = YYYY-MM-DD  value = %          (дневна стойност; средното
//                                                            за месеца от ECB е с датата на
//                                                            последния ден на месеца)
//   housing_loans     period = YYYY-MM     value = млн. €     extra = среден лихвен %
//   unemployment_bg   period = YYYY-Qn     value = %
//   employment_sofia  period = YYYY-Qn     value = % (15–64 г.)
//   house_prices_bg   period = YYYY-Qn     value = % год. изменение на цените на жилищата (Евростат HPI)
//   rents_bg          period = YYYY-MM     value = % год. изменение на наемите (Евростат ХИПЦ, CP041)
//   market_yield      period = YYYY-Qn     value = % брутна наемна доходност — само ръчно; ако
//                                                     има, замества доходността на портфейла
//
// source: seed (началните CSV от заданието), manual (въведено на ръка), ecb_avg,
// ecb_mir, eurostat. Автоматичното сваляне НЕ презаписва ръчно въведеното.
const fs = require('fs');
const path = require('path');

const SEED_DIR = path.join(__dirname, '..', '..', 'config', 'market_signals');
const SERIES = ['euribor_6m', 'housing_loans', 'unemployment_bg', 'employment_sofia', 'house_prices_bg', 'rents_bg', 'market_yield'];

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const QUARTER = /^\d{4}-Q[1-4]$/;
const PERIOD_RE = {
  euribor_6m: /^\d{4}-\d{2}-\d{2}$/,
  housing_loans: MONTH,
  unemployment_bg: QUARTER,
  employment_sofia: QUARTER,
  house_prices_bg: QUARTER,
  rents_bg: MONTH,
  market_yield: QUARTER,
};
const isQuarterly = (series) => PERIOD_RE[series] === QUARTER;

// „Q1 2025" → „2025-Q1"; вече нормализираното се връща както е.
function normQuarter(p) {
  const s = String(p || '').trim();
  const m = s.match(/^Q([1-4])\s+(\d{4})$/i) || s.match(/^(\d{4})-?Q([1-4])$/i);
  if (!m) return s;
  return /^Q/i.test(s) ? `${m[2]}-Q${m[1]}` : `${m[1]}-Q${m[2]}`;
}

function readCsv(file) {
  const text = fs.readFileSync(file, 'utf8').replace(/^﻿/, '').trim();
  const [head, ...lines] = text.split(/\r?\n/);
  const cols = head.split(',').map(s => s.trim());
  return lines.filter(Boolean).map(l => {
    const v = l.split(',').map(s => s.trim());
    return Object.fromEntries(cols.map((c, i) => [c, v[i]]));
  });
}

function seedRows(dir = SEED_DIR) {
  const out = [];
  for (const r of readCsv(path.join(dir, 'euribor_6m.csv'))) {
    out.push({ series: 'euribor_6m', period: r.date, value: Number(r.euribor_6m), extra: null });
  }
  for (const r of readCsv(path.join(dir, 'housing_loans.csv'))) {
    out.push({ series: 'housing_loans', period: r.month, value: Number(r.volume_m_eur), extra: r.avg_rate === '' ? null : Number(r.avg_rate) });
  }
  for (const r of readCsv(path.join(dir, 'labour.csv'))) {
    if (!SERIES.includes(r.indicator)) continue;
    out.push({ series: r.indicator, period: normQuarter(r.period), value: Number(r.value), extra: null });
  }
  return out;
}

function ensureMarketTables(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS market_series (
    series TEXT NOT NULL,
    period TEXT NOT NULL,
    value REAL,
    extra REAL,
    source TEXT,
    updated_at TEXT DEFAULT (datetime('now')),
    PRIMARY KEY (series, period)
  )`);
  // Началните данни — само ако ги няма (INSERT OR IGNORE: не пипа нищо налично).
  try {
    const ins = db.prepare(`INSERT OR IGNORE INTO market_series (series, period, value, extra, source) VALUES (?, ?, ?, ?, 'seed')`);
    for (const r of seedRows()) ins.run(r.series, r.period, r.value, r.extra);
  } catch (e) {
    console.error('[marketSignals] начални данни:', e.message);
  }
}

// Автоматичен източник: обновява всичко освен ръчно въведеното.
function upsertAuto(db, rows, source) {
  const st = db.prepare(`
    INSERT INTO market_series (series, period, value, extra, source, updated_at)
    VALUES (?, ?, ?, ?, ?, datetime('now'))
    ON CONFLICT(series, period) DO UPDATE SET
      value = excluded.value, extra = excluded.extra, source = excluded.source, updated_at = excluded.updated_at
    WHERE market_series.source IS NOT 'manual'`);
  let n = 0;
  for (const r of rows) {
    if (!PERIOD_RE[r.series]?.test(r.period) || !Number.isFinite(r.value)) continue;
    n += st.run(r.series, r.period, r.value, Number.isFinite(r.extra) ? r.extra : null, source).changes;
  }
  return n;
}

function validateManual({ series, period, value, extra }) {
  if (!SERIES.includes(series)) return 'Непознат сигнал';
  const p = isQuarterly(series) ? normQuarter(period) : String(period || '').trim();
  if (!PERIOD_RE[series].test(p)) {
    return series === 'euribor_6m' ? 'Датата трябва да е ГГГГ-ММ-ДД'
      : PERIOD_RE[series] === MONTH ? 'Месецът трябва да е ГГГГ-ММ' : 'Тримесечието трябва да е ГГГГ-Qn (напр. 2026-Q3)';
  }
  const v = Number(value);
  if (!Number.isFinite(v)) return 'Стойността трябва да е число';
  if (extra !== undefined && extra !== null && extra !== '' && !Number.isFinite(Number(extra))) return 'Лихвата трябва да е число';
  return null;
}

function upsertManual(db, { series, period, value, extra }) {
  const p = isQuarterly(series) ? normQuarter(period) : String(period).trim();
  const ex = extra === undefined || extra === null || extra === '' ? null : Number(extra);
  db.prepare(`
    INSERT INTO market_series (series, period, value, extra, source, updated_at)
    VALUES (?, ?, ?, ?, 'manual', datetime('now'))
    ON CONFLICT(series, period) DO UPDATE SET
      value = excluded.value, extra = excluded.extra, source = 'manual', updated_at = excluded.updated_at`
  ).run(series, p, Number(value), ex);
  return { series, period: p };
}

function deleteManual(db, series, period) {
  return db.prepare(`DELETE FROM market_series WHERE series=? AND period=? AND source='manual'`).run(series, period).changes;
}

function readSeries(db) {
  const out = Object.fromEntries(SERIES.map(s => [s, []]));
  for (const r of db.prepare('SELECT series, period, value, extra, source, updated_at FROM market_series ORDER BY series, period').all()) {
    if (out[r.series]) out[r.series].push(r);
  }
  return out;
}

module.exports = {
  SERIES, PERIOD_RE, isQuarterly, normQuarter, readCsv, seedRows, ensureMarketTables, upsertAuto, validateManual,
  upsertManual, deleteManual, readSeries,
};
