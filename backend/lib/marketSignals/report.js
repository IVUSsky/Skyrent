// Отчетът: самостоятелен HTML с таблицата, извода и 3 графики (вградени SVG —
// отваря се без интернет, печата се като PDF от браузъра).

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmt = (n, d = 2) => (n === null || n === undefined || !Number.isFinite(Number(n)) ? '—'
  : Number(n).toFixed(d).replace('.', ','));
const signed = (n, d = 2, unit = '') => (n === null || n === undefined ? '—' : `${n > 0 ? '+' : n < 0 ? '−' : ''}${fmt(Math.abs(n), d)}${unit}`);
const dmy = (p) => (/^\d{4}-\d{2}-\d{2}$/.test(p || '') ? `${p.slice(8, 10)}.${p.slice(5, 7)}.${p.slice(0, 4)}` : p || '—');
const MONTHS = ['яну', 'фев', 'мар', 'апр', 'май', 'юни', 'юли', 'авг', 'сеп', 'окт', 'ное', 'дек'];
const monthLabel = (ym) => `${MONTHS[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;

const COLORS = { green: '#16a34a', amber: '#d97706', red: '#dc2626', grey: '#9ca3af' };
const DOT = { green: '🟢', amber: '🟡', red: '🔴', grey: '⚪' };
const WORD = { green: 'зелено', amber: 'жълто', red: 'червено', grey: 'няма данни' };
const INK = '#374151', GRID = '#e5e7eb', S1 = '#2563eb', S2 = '#f97316';

function scale(min, max, a, b) { return (v) => (max === min ? (a + b) / 2 : a + (v - min) / (max - min) * (b - a)); }

// Линия за EURIBOR с праговете.
function euriborChart(rows, cfg) {
  const W = 720, H = 260, L = 44, R = 12, T = 14, B = 34;
  const pts = rows.filter(r => r.period >= `${Number(rows.at(-1)?.period.slice(0, 4) || 2026) - 1}-01-01`);
  if (pts.length < 2) return '<p>Няма достатъчно данни за графика.</p>';
  const t = (p) => Date.parse(p);
  const xs = scale(t(pts[0].period), t(pts.at(-1).period), L, W - R);
  const vals = pts.map(p => p.value).concat([cfg.red, cfg.amber]);
  const lo = Math.floor(Math.min(...vals) * 2) / 2 - 0.25, hi = Math.ceil(Math.max(...vals) * 2) / 2 + 0.25;
  const ys = scale(lo, hi, H - B, T);
  const ticks = []; for (let v = Math.ceil(lo * 2) / 2; v <= hi; v += 0.5) ticks.push(v);
  const path = pts.map((p, i) => `${i ? 'L' : 'M'}${xs(t(p.period)).toFixed(1)},${ys(p.value).toFixed(1)}`).join(' ');
  // Етикетът на прага — от страната, където линията е по-далеч от него (да не се застъпват).
  const thr = (v, c, label) => {
    const left = Math.abs(pts[pts.length - 1].value - v) < Math.abs(pts[0].value - v);
    return `<line x1="${L}" x2="${W - R}" y1="${ys(v)}" y2="${ys(v)}" stroke="${c}" stroke-dasharray="5 4"/>
    <text x="${left ? L + 4 : W - R}" y="${ys(v) - 4}" text-anchor="${left ? 'start' : 'end'}" fill="${c}" font-size="11">${label} ${fmt(v, 1)}%</text>`;
  };
  const years = [...new Set(pts.map(p => p.period.slice(0, 4)))];
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="EURIBOR 6M">
    ${ticks.map(v => `<line x1="${L}" x2="${W - R}" y1="${ys(v)}" y2="${ys(v)}" stroke="${GRID}"/><text x="${L - 6}" y="${ys(v) + 4}" text-anchor="end" font-size="11" fill="${INK}">${fmt(v, 1)}</text>`).join('')}
    ${thr(cfg.red, COLORS.red, 'червено ≥')}${thr(cfg.amber, COLORS.amber, 'жълто ≥')}
    <path d="${path}" fill="none" stroke="${S1}" stroke-width="2.5"/>
    ${pts.map(p => `<circle cx="${xs(t(p.period))}" cy="${ys(p.value)}" r="2.5" fill="${S1}"><title>${dmy(p.period)}: ${fmt(p.value, 3)}%</title></circle>`).join('')}
    ${years.map(y => { const x = xs(t(`${y}-01-01`)); return x >= L ? `<text x="${x}" y="${H - 10}" font-size="11" fill="${INK}">${y}</text>` : ''; }).join('')}
  </svg>`;
}

// Групирани колони: обем по месеци, предходната година срещу текущата.
function loansChart(rows) {
  if (!rows.length) return '<p>Няма данни.</p>';
  const y2 = Number(rows.at(-1).period.slice(0, 4)), y1 = y2 - 1;
  const get = (y, m) => rows.find(r => r.period === `${y}-${String(m).padStart(2, '0')}`)?.value ?? null;
  const W = 720, H = 260, L = 44, R = 12, T = 14, B = 40;
  const max = Math.max(...rows.filter(r => r.period >= `${y1}-01`).map(r => r.value), 1);
  const ys = scale(0, max * 1.1, H - B, T);
  const gw = (W - L - R) / 12, bw = gw * 0.36;
  const bars = [];
  for (let m = 1; m <= 12; m++) {
    const x0 = L + (m - 1) * gw + gw * 0.12;
    for (const [i, y, c] of [[0, y1, '#94a3b8'], [1, y2, S1]]) {
      const v = get(y, m);
      if (v === null) continue;
      bars.push(`<rect x="${x0 + i * bw}" y="${ys(v)}" width="${bw - 2}" height="${H - B - ys(v)}" fill="${c}"><title>${MONTHS[m - 1]} ${y}: ${fmt(v, 1)} млн. €</title></rect>`);
    }
    bars.push(`<text x="${x0 + bw}" y="${H - B + 14}" text-anchor="middle" font-size="11" fill="${INK}">${MONTHS[m - 1]}</text>`);
  }
  const ticks = [0, max * 0.25, max * 0.5, max * 0.75, max].map(v => Math.round(v / 50) * 50);
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Нови жилищни кредити">
    ${[...new Set(ticks)].map(v => `<line x1="${L}" x2="${W - R}" y1="${ys(v)}" y2="${ys(v)}" stroke="${GRID}"/><text x="${L - 6}" y="${ys(v) + 4}" text-anchor="end" font-size="11" fill="${INK}">${v}</text>`).join('')}
    ${bars.join('')}
    <rect x="${L}" y="${H - 14}" width="10" height="10" fill="#94a3b8"/><text x="${L + 14}" y="${H - 5}" font-size="11" fill="${INK}">${y1}</text>
    <rect x="${L + 60}" y="${H - 14}" width="10" height="10" fill="${S1}"/><text x="${L + 74}" y="${H - 5}" font-size="11" fill="${INK}">${y2}</text>
  </svg>`;
}

// Колони: безработица (България) и заетост (София) по тримесечия — две панела,
// защото мащабите са различни (≈3% срещу ≈78%).
function labourChart(unemp, empl) {
  const panel = (rows, title, color, x0, w, H, T, B, fmtd) => {
    const pts = rows.slice(-8);
    if (!pts.length) return `<text x="${x0}" y="${T + 20}" font-size="12" fill="${INK}">${title}: няма данни</text>`;
    const max = Math.max(...pts.map(p => p.value)) * 1.15;
    const ys = scale(0, max, H - B, T + 16);
    const bw = w / pts.length;
    return `<text x="${x0}" y="${T + 6}" font-size="12" font-weight="600" fill="${INK}">${title}</text>` + pts.map((p, i) => {
      const x = x0 + i * bw + bw * 0.15;
      return `<rect x="${x}" y="${ys(p.value)}" width="${bw * 0.7}" height="${H - B - ys(p.value)}" fill="${color}"><title>${p.period}: ${fmtd(p.value)}%</title></rect>
        <text x="${x + bw * 0.35}" y="${ys(p.value) - 4}" text-anchor="middle" font-size="10" fill="${INK}">${fmtd(p.value)}</text>
        <text x="${x + bw * 0.35}" y="${H - B + 14}" text-anchor="middle" font-size="10" fill="${INK}">${p.period.replace('-', ' ')}</text>`;
    }).join('');
  };
  const W = 720, H = 240, T = 8, B = 28;
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Безработица и заетост">
    ${panel(unemp, 'Безработица, България (%)', S2, 10, 340, H, T, B, v => fmt(v, 1))}
    ${panel(empl, 'Заетост 15–64, София (%)', '#0d9488', 380, 330, H, T, B, v => fmt(v, 1))}
  </svg>`;
}

function signalRows(r) {
  const s = r.signals;
  const e = s.euribor_6m, l = s.housing_loans, u = s.unemployment;
  const rows = [
    ['EURIBOR 6M', e.value !== undefined ? `${fmt(e.value, 3)}% (${dmy(e.period)})` : '—',
      e.change !== null && e.change !== undefined ? `${signed(e.change)} пункта от януари ${e.base_period?.slice(0, 4)}` : (e.note || '—'), e.color],
    ['Нови жилищни кредити', l.value !== undefined ? `€${fmt(l.value, 1)} млн. (${monthLabel(l.period)})` : '—',
      l.change_pct === null || l.change_pct === undefined ? (l.note || '—')
        : l.basis === '3m' ? `${signed(l.change_pct, 1, '%')} за ${MONTHS[Number(l.window_from.slice(5, 7)) - 1]}–${monthLabel(l.window_to)} спрямо година по-рано`
        : `${signed(l.change_pct, 1, '%')} спрямо ${monthLabel(l.prev_period)}`, l.color],
    ['Безработица', u.value !== undefined ? `${fmt(u.value, 1)}% (${u.period?.replace('-', ' ')})` : '—',
      u.change !== null && u.change !== undefined ? `${signed(u.change, 1)} пункта за година` : (u.note || '—'), u.color],
  ];
  const sp = s.spread, pf = s.portfolio;
  if (sp) {
    rows.push(['Доходност − лихва', sp.value !== null && sp.value !== undefined ? `${signed(sp.value)} пункта` : '—',
      sp.value !== null && sp.value !== undefined
        ? `доходност ${fmt(sp.yield)}% ${sp.yield_source === 'manual' ? `(ръчно, ${esc(sp.yield_period)})` : '(нашите имоти по пазарна оценка)'} − лихва по нов кредит ${fmt(sp.financing_rate)}%`
        : (sp.note || '—'), sp.color]);
  }
  if (pf) {
    rows.push(['Нашият портфейл', pf.occupancy_pct !== undefined ? `заетост ${fmt(pf.occupancy_pct, 1)}%${pf.dscr !== null ? ` · наеми/вноски ${fmt(pf.dscr)}×` : ''}` : '—',
      pf.drivers?.length ? pf.drivers.join(', ') : pf.checks ? 'всички показатели са в норма' : (pf.note || '—'), pf.color]);
  }
  return rows;
}

// Тенденцията цени/наеми (Евростат) и показателите на портфейла — под таблицата.
function contextHtml(r) {
  const out = [];
  const t = r.signals.spread?.trend;
  if (t && t.yield_change_pct !== null) {
    out.push(`<p><b>Цени срещу наеми (цяла България, Евростат):</b> цените на жилищата ${signed(t.price_yoy, 1, '%')} за година (${esc(t.price_period?.replace('-', ' '))}), наемите ${signed(t.rent_yoy, 1, '%')} (${monthLabel(t.rent_period)}). При тази тенденция наемната доходност се променя с ${signed(t.yield_change_pct, 1, '%')} годишно.</p>`);
  }
  const p = r.signals.portfolio;
  if (p?.checks) {
    const rel = p.relets.n ? `${p.relets.n} смени на наемател за 12 месеца: средно ${fmt(p.relets.avg_days, 0)} празни дни, наемът ${signed(p.relets.avg_rent_change_pct, 1, '%')}` : 'няма смяна на наемател за 12 месеца';
    out.push(`<p><b>Нашият портфейл:</b> отдадени ${p.let} от ${p.active} активни имота; месечни наеми €${fmt(p.rent_roll, 0)}, вноски €${fmt(p.debt_service, 0)}; ${rel}; просрочени наеми ${p.overdue.count} (€${fmt(p.overdue.amount, 0)}, ${fmt(p.overdue.pct, 1)}% от месечните наеми).</p>`);
  }
  return out.join('');
}

function buildReportHtml(r, { date = new Date().toISOString().slice(0, 10) } = {}) {
  const rows = signalRows(r);
  const loans = (r.loans || []).map(p => `<li><b>${esc(p.name)}</b>: ${p.new_payment !== undefined
    ? `нова лихва ${fmt(p.new_rate)}%, вноска €${fmt(p.new_payment)}${p.difference !== undefined ? ` (${signed(p.difference)} € спрямо сега)` : ''}`
    : p.new_rate !== undefined ? `нова лихва ${fmt(p.new_rate)}% (вноската не е изчислена — липсва: ${esc(p.missing.join(', '))})`
    : `не е изчислено — липсва: ${esc(p.missing.join(', '))}`}${p.next_reset ? ` · преизчисляване ${dmy(p.next_reset)}` : ''}${p.warning ? `<br><span class="warn">⚠ ${esc(p.warning)}</span>` : ''}</li>`).join('');
  return `<!DOCTYPE html><html lang="bg"><head><meta charset="utf-8"><title>Пазарни сигнали ${date}</title>
<style>body{font-family:system-ui,Segoe UI,Arial,sans-serif;color:${INK};max-width:780px;margin:24px auto;padding:0 16px}
h1{font-size:22px;margin:0 0 4px}h2{font-size:16px;margin:28px 0 8px}table{border-collapse:collapse;width:100%}
td,th{border-bottom:1px solid ${GRID};padding:8px 6px;text-align:left;font-size:14px}th{font-size:12px;color:#6b7280;text-transform:uppercase}
.regime{display:inline-block;padding:6px 12px;border-radius:8px;font-weight:600;margin:10px 0}.muted{color:#6b7280;font-size:12px}.warn{color:#b45309}</style></head><body>
<h1>Пазарни сигнали — Индекс за решения</h1><div class="muted">Sky Capital · ${dmy(date)}</div>
<div class="regime" style="background:${r.index.regime === 'pause' ? '#fee2e2' : r.index.regime === 'caution' ? '#fef3c7' : '#dcfce7'}">${esc(r.index.label)} — ${esc(r.index.action)}</div>
<p><b>Извод:</b> ${esc(r.index.conclusion)}</p>
<table><tr><th>Сигнал</th><th>Стойност</th><th>Промяна</th><th>Цвят</th></tr>
${rows.map(([n, v, c, col]) => `<tr><td>${n}</td><td>${esc(v)}</td><td>${esc(c)}</td><td>${DOT[col] || ''} ${WORD[col] || ''}</td></tr>`).join('')}</table>
<p class="muted">Правило: 0 червени → нормален режим; 1 червен → нови сделки само далеч под пазара; ${r.thresholds.rule.pause_if_red_count_gte} или повече → пауза на покупките, пази кеш.</p>
${contextHtml(r)}
<h2>EURIBOR 6M (%)</h2>${euriborChart(r.series.euribor_6m, r.thresholds.euribor_6m)}
<h2>Нови жилищни кредити (млн. €)</h2>${loansChart(r.series.housing_loans)}
<h2>Безработица и заетост</h2>${labourChart(r.series.unemployment_bg, r.series.employment_sofia)}
${loans ? `<h2>Кредитите при текущия EURIBOR</h2><ul>${loans}</ul>` : ''}
<p class="muted">Източници: ECB Data Portal (EURIBOR 6M — средно за месеца; лихвена статистика MIR на БНБ), Евростат une_rt_q (НРС на НСИ), prc_hpi_q (цени на жилищата), prc_hicp_minr CP041 (наеми); Skyrent (имоти, договори, фактури, кредити); ръчно въведени стойности.</p>
</body></html>`;
}

module.exports = { buildReportHtml, euriborChart, loansChart, labourChart, signalRows };
