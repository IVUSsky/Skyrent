// Пазарни сигнали — „Индекс за решения" на Sky Capital.
// Сглобява данните (store), праговете (config), сигналите (signals), кредитите
// (loans), свалянето (fetchers) и известяването (notify).
const { readSeries, upsertAuto } = require('./store');
const { loadConfig } = require('./config');
const { computeSignals } = require('./signals');
const { loanProjection } = require('./loans');
const { portfolioStats } = require('./portfolio');
const fetchers = require('./fetchers');
const N = require('./notify');

const FETCH_KEY = 'market_signals_fetch';

function readJson(db, key) {
  try { const r = db.prepare('SELECT value FROM settings WHERE key=?').get(key); return r ? JSON.parse(r.value) : null; }
  catch (_) { return null; }
}
function writeJson(db, key, v) {
  db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(key, JSON.stringify(v));
}

function evaluate(db, { cfg = loadConfig(), today = new Date() } = {}) {
  const series = readSeries(db);
  const portfolio = portfolioStats(db, today);
  const result = computeSignals(series, cfg, { portfolio });
  const euribor = result.signals.euribor_6m.value ?? null;
  return {
    ...result,
    series,
    thresholds: { euribor_6m: cfg.euribor_6m, housing_loans: cfg.housing_loans, unemployment: cfg.unemployment, spread: cfg.spread, portfolio: cfg.portfolio, rule: cfg.rule },
    loans: cfg.loans.map(l => loanProjection(l, euribor, today)),
    fetch: readJson(db, FETCH_KEY),
    state: N.readState(db),
  };
}

const JOBS = {
  euribor: { fn: fetchers.fetchEuribor, source: 'ecb_avg' },
  housing_loans: { fn: fetchers.fetchHousingLoans, source: 'ecb_mir' },
  unemployment: { fn: fetchers.fetchUnemployment, source: 'eurostat' },
  prices_rents: { fn: fetchers.fetchPricesRents, source: 'eurostat' },
};

// Сваля избраните сигнали; грешка в един не спира другите.
async function refresh(db, { only = Object.keys(JOBS), fetchImpl } = {}) {
  const status = readJson(db, FETCH_KEY) || {};
  for (const k of only) {
    const job = JOBS[k];
    if (!job) continue;
    try {
      const rows = await job.fn({ fetchImpl });
      const changed = upsertAuto(db, rows, job.source);
      status[k] = { at: new Date().toISOString(), ok: true, rows: rows.length, changed };
    } catch (e) {
      status[k] = { ...(status[k] || {}), at: new Date().toISOString(), ok: false, error: e.message,
        last_ok_at: status[k]?.ok ? status[k].at : status[k]?.last_ok_at || null };
    }
  }
  writeJson(db, FETCH_KEY, status);
  return status;
}

// Имейл до админите през Resend (като останалите известия на Skyrent).
async function emailAdmins(db, subject, html) {
  const key = process.env.RESEND_API_KEY;
  if (!key) return 0;
  const from = `Sky Capital <${process.env.RESEND_FROM_EMAIL || 'info@skycapital.pro'}>`;
  const to = db.prepare("SELECT email FROM users WHERE role='admin' AND email IS NOT NULL AND email != ''").all().map(u => u.email);
  let sent = 0;
  for (const addr of to) {
    try {
      const r = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from, to: [addr], subject, html }),
      });
      if (r.ok) sent++;
    } catch (e) { console.error('[marketSignals] имейл:', e.message); }
  }
  return sent;
}

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function summaryHtml(r, reasons) {
  const { signalRows } = require('./report');
  const rows = signalRows(r);
  return `<div style="font-family:Arial,sans-serif;color:#374151">
    ${reasons.length ? `<p><b>Какво се промени:</b></p><ul>${reasons.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
    <p style="font-size:16px"><b>${esc(r.index.label)}</b> — ${esc(r.index.action)}</p>
    <p>${esc(r.index.conclusion)}</p>
    <table cellpadding="6" style="border-collapse:collapse">${rows.map(([n, v, c, col]) =>
      `<tr><td>${N.ICON[col] || ''}</td><td><b>${n}</b></td><td>${esc(v)}</td><td>${esc(c)}</td></tr>`).join('')}</table>
    <p style="color:#6b7280;font-size:12px">Skyrent → Пазарни сигнали</p></div>`;
}

// Изчислява, сравнява с последното състояние и известява само при промяна.
async function checkAndNotify(db, { today = new Date(), send = emailAdmins, notifyAdmin } = {}) {
  const r = evaluate(db, { today });
  const prev = N.readState(db);
  const cur = N.stateOf(r);
  const reasons = N.changesToNotify(prev, cur, today);
  N.saveState(db, cur);
  if (reasons.length) {
    const title = `Пазарни сигнали: ${r.index.label}`;
    try { (notifyAdmin || require('../notify').notifyAdmin)(db, { kind: 'market_signals', title, body: reasons.join(' · '), link: 'market' }); }
    catch (e) { console.error('[marketSignals] камбанка:', e.message); }
    await send(db, `📡 ${title}`, summaryHtml(r, reasons));
  }
  return { reasons, regime: r.index.regime };
}

// 10 януари и 10 юли: EURIBOR преди преизчисляването, с новата вноска.
async function sendResetReminder(db, { today = new Date(), send = emailAdmins } = {}) {
  const r = evaluate(db, { today });
  const e = r.signals.euribor_6m;
  const items = r.loans.map(p => `<li><b>${esc(p.name)}</b>: ${p.new_payment !== undefined
    ? `нова лихва ${p.new_rate}%, вноска €${p.new_payment}${p.difference !== undefined ? ` (${p.difference > 0 ? '+' : ''}${p.difference} € спрямо сега)` : ''}`
    : `вноската не е изчислена — липсва: ${esc(p.missing.join(', ')) || 'EURIBOR'}`}${p.warning ? `<br><i>${esc(p.warning)}</i>` : ''}</li>`).join('');
  const html = `<div style="font-family:Arial,sans-serif;color:#374151">
    <p>EURIBOR 6M: <b>${e.value ?? '—'}%</b> (${esc(e.period || '—')}). Ипотеките се преизчисляват на <b>15 ${today.getMonth() === 0 ? 'януари' : 'юли'}</b>.</p>
    ${items ? `<ul>${items}</ul>` : '<p>Няма въведени кредити в config/market_signals.yaml.</p>'}
    ${summaryHtml(r, [])}</div>`;
  return send(db, `📡 EURIBOR преди преизчисляването на ипотеките (${e.value ?? '—'}%)`, html);
}

module.exports = { evaluate, refresh, checkAndNotify, sendResetReminder, emailAdmins, FETCH_KEY, JOBS };
