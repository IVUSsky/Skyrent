// Сваляне на данните от официалните безплатни API-та (проверени на 11.12.2026).
//
//  • EURIBOR 6M — ECB Data Portal, FM.M.U2.EUR.RT.MM.EURIBOR6MD_.HSTA (средно за
//    месеца). Дневна серия в ECB няма (D.… връща 404) — дневната стойност се
//    въвежда на ръка. Средното се записва с датата на последния ден на месеца.
//  • Нови жилищни кредити — данните на БНБ, които БНБ подава на ECB (набор MIR):
//    MIR.M.BG.B.A2C.A.{B|R}.A.2250.{BGN|EUR}.N — обем (млн.) и лихва на новия
//    бизнес, домакинства, за жилище. До края на 2025 г. кредитите са основно в
//    лева → общо = BGN / 1,95583 + EUR; лихвата е среднопретеглена по обема.
//    Така сметнато дава числата от пресъобщенията на БНБ (±0,2 млн. за 2025 г.).
//    Сайтът на БНБ няма постоянни адреси на Excel файловете — затова не оттам.
//  • Безработица — Евростат une_rt_q (НРС на НСИ), България, 15–74 г., без
//    сезонно изглаждане (= публикуваното от НСИ: Q1 2025 3,9%, Q1 2026 3,2%).
//    Заетостта в София (15–64 г.) няма API — само ръчно.

const EUR_BGN = 1.95583;
const ECB = 'https://data-api.ecb.europa.eu/service/data';
const EUROSTAT = 'https://ec.europa.eu/eurostat/api/dissemination/statistics/1.0/data';
const UA = { 'User-Agent': 'Skyrent/1.0 (market-signals)', Accept: '*/*' };

// CSV ред с кавички (ECB слага запетаи в заглавията).
function csvLine(line) {
  const out = []; let cur = ''; let q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') q = false;
      else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out;
}

// ECB csvdata → { 'YYYY-MM': число }
function parseEcbCsv(text) {
  const lines = String(text || '').replace(/^﻿/, '').trim().split(/\r?\n/);
  if (lines.length < 2) return {};
  const head = csvLine(lines[0]);
  const ti = head.indexOf('TIME_PERIOD'), vi = head.indexOf('OBS_VALUE');
  if (ti < 0 || vi < 0) throw new Error('ECB: неочакван формат (няма TIME_PERIOD/OBS_VALUE)');
  const out = {};
  for (const l of lines.slice(1)) {
    const c = csvLine(l);
    if (c[vi] !== '' && c[vi] !== undefined && Number.isFinite(Number(c[vi]))) out[c[ti]] = Number(c[vi]);
  }
  return out;
}

// Евростат JSON-stat (една серия) → { 'YYYY-Qn': число }
function parseEurostat(json) {
  const idx = json?.dimension?.time?.category?.index;
  if (!idx) throw new Error('Евростат: неочакван формат');
  const out = {};
  for (const [period, i] of Object.entries(idx)) {
    const v = json.value?.[i] ?? json.value?.[String(i)];
    if (v !== undefined && v !== null) out[period] = Number(v);
  }
  return out;
}

const lastDayOfMonth = (ym) => {
  const [y, m] = ym.split('-').map(Number);
  return `${ym}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`;
};

function euriborRows(monthly) {
  return Object.entries(monthly).map(([ym, v]) => ({
    series: 'euribor_6m', period: lastDayOfMonth(ym), value: Math.round(v * 1000) / 1000, extra: null,
  }));
}

// Обем и лихва в лева и в евро → общо в евро за месеца.
function combineLoans({ volBgn = {}, volEur = {}, rateBgn = {}, rateEur = {} }) {
  const months = [...new Set([...Object.keys(volBgn), ...Object.keys(volEur)])].sort();
  return months.map(m => {
    const b = (volBgn[m] || 0) / EUR_BGN;
    const e = volEur[m] || 0;
    const total = b + e;
    if (!total) return null;
    const wr = (rateBgn[m] ?? 0) * b + (rateEur[m] ?? 0) * e;
    const known = (rateBgn[m] !== undefined ? b : 0) + (rateEur[m] !== undefined ? e : 0);
    return {
      series: 'housing_loans', period: m, value: Math.round(total * 10) / 10,
      extra: known ? Math.round(wr / known * 100) / 100 : null,
    };
  }).filter(Boolean);
}

function unemploymentRows(byQuarter) {
  return Object.entries(byQuarter).map(([q, v]) => ({ series: 'unemployment_bg', period: q, value: v, extra: null }));
}

async function get(url, fetchImpl, kind = 'text') {
  const r = await fetchImpl(url, { headers: UA, signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw new Error(`HTTP ${r.status} от ${new URL(url).host}`);
  return kind === 'json' ? r.json() : r.text();
}

const startMonth = (monthsBack, now = new Date()) => {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - monthsBack, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
};

async function fetchEuribor({ fetchImpl = fetch, now } = {}) {
  const text = await get(`${ECB}/FM/M.U2.EUR.RT.MM.EURIBOR6MD_.HSTA?format=csvdata&startPeriod=${startMonth(30, now)}`, fetchImpl);
  return euriborRows(parseEcbCsv(text));
}

async function fetchHousingLoans({ fetchImpl = fetch, now } = {}) {
  const sp = startMonth(30, now);
  const one = (k) => get(`${ECB}/MIR/M.BG.B.A2C.A.${k}.N?format=csvdata&startPeriod=${sp}`, fetchImpl)
    .then(parseEcbCsv)
    // серията в лева спира с еврото — 404 за нея не е грешка
    .catch(e => (/HTTP 404/.test(e.message) ? {} : Promise.reject(e)));
  const [volBgn, volEur, rateBgn, rateEur] = await Promise.all([
    one('B.A.2250.BGN'), one('B.A.2250.EUR'), one('R.A.2250.BGN'), one('R.A.2250.EUR'),
  ]);
  return combineLoans({ volBgn, volEur, rateBgn, rateEur });
}

async function fetchUnemployment({ fetchImpl = fetch } = {}) {
  const json = await get(`${EUROSTAT}/une_rt_q?geo=BG&age=Y15-74&sex=T&unit=PC_ACT&s_adj=NSA&sinceTimePeriod=2023-Q1`, fetchImpl, 'json');
  return unemploymentRows(parseEurostat(json));
}

// Цени на жилищата и наеми — Евростат, цяла България, годишно изменение в %:
//  • prc_hpi_q (индекс на цените на жилищата, всички жилища), тримесечно;
//  • prc_hicp_minr, coicop18 = CP041 (ХИПЦ „действително платени наеми“), месечно.
//    От 2026 г. ХИПЦ е по COICOP 2018 в prc_hicp_minr; старата prc_hicp_manr спира на 12.2025.
const normMonth = (p) => String(p).replace(/^(\d{4})M(\d{2})$/, '$1-$2');
function pricesRentsRows(prices, rents) {
  return [
    ...Object.entries(prices).map(([q, v]) => ({ series: 'house_prices_bg', period: q, value: v, extra: null })),
    ...Object.entries(rents).map(([m, v]) => ({ series: 'rents_bg', period: normMonth(m), value: v, extra: null })),
  ];
}

async function fetchPricesRents({ fetchImpl = fetch } = {}) {
  const [hpi, hicp] = await Promise.all([
    get(`${EUROSTAT}/prc_hpi_q?geo=BG&purchase=TOTAL&unit=RCH_A&sinceTimePeriod=2023-Q1`, fetchImpl, 'json'),
    get(`${EUROSTAT}/prc_hicp_minr?geo=BG&coicop18=CP041&unit=RCH_A&sinceTimePeriod=2024-01`, fetchImpl, 'json'),
  ]);
  return pricesRentsRows(parseEurostat(hpi), parseEurostat(hicp));
}

module.exports = {
  fetchEuribor, fetchHousingLoans, fetchUnemployment, fetchPricesRents,
  _test: { csvLine, parseEcbCsv, parseEurostat, euriborRows, combineLoans, unemploymentRows, pricesRentsRows, lastDayOfMonth, startMonth },
};
