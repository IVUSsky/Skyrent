// Петте сигнала и „Индексът за решения" — чисти функции (без база и мрежа).
//
//   EURIBOR 6M        — цената на парите: последната стойност спрямо януари на годината
//   Жилищни кредити   — търсенето: последните 3 месеца спрямо същите 3 година по-рано
//   Безработица       — платежоспособността: последното тримесечие спрямо година по-рано
//   Доходност − лихва — носи ли имотът повече, отколкото струва кредитът
//   Нашият портфейл   — заетост, покритие на вноските, смяна на наематели, просрочия
//
// Правило: 0 червени → нормален режим; 1 → нови сделки само далеч под пазара;
// >= rule.pause_if_red_count_gte → пауза на покупките, пази кеш.

const r1 = (n) => Math.round(n * 10) / 10;
const r2 = (n) => Math.round(n * 100) / 100;
const last = (arr) => (arr && arr.length ? arr[arr.length - 1] : null);
const byPeriod = (rows) => [...(rows || [])].filter(r => Number.isFinite(Number(r.value)))
  .sort((a, b) => (a.period < b.period ? -1 : a.period > b.period ? 1 : 0));

function euriborSignal(rows, t) {
  const s = byPeriod(rows);
  const cur = last(s);
  if (!cur) return { key: 'euribor_6m', color: 'grey', note: 'няма данни' };
  const year = cur.period.slice(0, 4);
  const base = s.find(r => r.period.startsWith(`${year}-01`)) || null;
  const value = Number(cur.value);
  const color = value >= t.red ? 'red' : value >= t.amber ? 'amber' : 'green';
  return {
    key: 'euribor_6m', color, value, period: cur.period, source: cur.source,
    base: base ? Number(base.value) : null, base_period: base?.period || null,
    change: base ? r2(value - Number(base.value)) : null,
    note: base ? null : `няма стойност от януари ${year} за сравнение`,
  };
}

const addMonths = (ym, k) => {
  const d = new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)) - 1 + k, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
};
const yearBefore = (p) => `${Number(p.slice(0, 4)) - 1}${p.slice(4)}`;

// Сборът за последните 3 месеца спрямо същите 3 месеца година по-рано — един
// месец е шумен (окт. 2026: −0,2% стига за жълто). Ако някой от шестте месеца
// липсва — сравнява само последния месец (basis: '1m').
function loansSignal(rows, t) {
  const s = byPeriod(rows);
  const cur = last(s);
  if (!cur) return { key: 'housing_loans', color: 'grey', note: 'няма данни' };
  const prevPeriod = yearBefore(cur.period);
  const prev = s.find(r => r.period === prevPeriod) || null;
  const value = Number(cur.value);
  const monthChange = prev && Number(prev.value) ? r1((value - Number(prev.value)) / Number(prev.value) * 100) : null;
  const out = {
    key: 'housing_loans', value, period: cur.period, rate: cur.extra ?? null, source: cur.source,
    prev: prev ? Number(prev.value) : null, prev_period: prevPeriod, month_change_pct: monthChange,
  };
  const months = [-2, -1, 0].map(k => addMonths(cur.period, k));
  const find = (p) => s.find(r => r.period === p);
  const now3 = months.map(find), before3 = months.map(m => find(yearBefore(m)));
  if (now3.every(Boolean) && before3.every(r => r && Number(r.value))) {
    const a = now3.reduce((x, r) => x + Number(r.value), 0), b = before3.reduce((x, r) => x + Number(r.value), 0);
    const change = r1((a - b) / b * 100);
    return {
      ...out, basis: '3m', window_from: months[0], window_to: months[2], sum_3m: r1(a), prev_sum_3m: r1(b),
      change_pct: change, color: change < t.red ? 'red' : change < t.amber ? 'amber' : 'green', note: null,
    };
  }
  if (monthChange === null) return { ...out, basis: '1m', color: 'amber', change_pct: null, note: 'няма данни за сравнение' };
  return { ...out, basis: '1m', change_pct: monthChange, color: monthChange < t.red ? 'red' : monthChange < t.amber ? 'amber' : 'green', note: null };
}

// Как се движат цените спрямо наемите (Евростат, цяла България) — фон, без цвят.
// yield_change_pct: с колко % се променя доходността за година, ако тенденцията продължи.
function marketTrend(series) {
  const hp = last(byPeriod(series.house_prices_bg)), rn = last(byPeriod(series.rents_bg));
  if (!hp && !rn) return null;
  return {
    price_yoy: hp ? Number(hp.value) : null, price_period: hp?.period || null,
    rent_yoy: rn ? Number(rn.value) : null, rent_period: rn?.period || null,
    yield_change_pct: hp && rn ? r1(((1 + Number(rn.value) / 100) / (1 + Number(hp.value) / 100) - 1) * 100) : null,
  };
}

// Доходност − лихва (в пунктове). Доходността: последната ръчна „Пазарна доходност“,
// иначе наемите / пазарната оценка на нашите отдадени имоти. Лихвата: средната по
// нови жилищни кредити (БНБ/ECB MIR) или число от YAML.
function spreadSignal(series, t, portfolio) {
  const manual = last(byPeriod(series.market_yield));
  const y = manual ? { value: Number(manual.value), source: 'manual', period: manual.period }
    : portfolio && portfolio.yield_market !== null ? { value: portfolio.yield_market, source: 'portfolio', n: portfolio.yield_n } : null;
  const mir = last(byPeriod(series.housing_loans).filter(r => r.extra !== null && r.extra !== undefined && Number.isFinite(Number(r.extra))));
  const fin = t.financing === 'market'
    ? (mir ? { rate: Number(mir.extra), period: mir.period, source: 'market' } : null)
    : { rate: t.financing, period: null, source: 'config' };
  const out = {
    key: 'spread',
    yield: y ? y.value : null, yield_source: y?.source || null, yield_period: y?.period || null, yield_n: y?.n ?? null,
    financing_rate: fin ? fin.rate : null, financing_period: fin?.period || null, financing_source: fin?.source || null,
    trend: marketTrend(series),
  };
  if (!y) return { ...out, value: null, color: 'grey', note: 'няма доходност — нужни са наеми и пазарна оценка на имотите или ръчна стойност' };
  if (!fin) return { ...out, value: null, color: 'grey', note: 'няма лихва по нови кредити' };
  const value = r2(y.value - fin.rate);
  return { ...out, value, color: value < t.red ? 'red' : value < t.amber ? 'amber' : 'green', note: null };
}

// Нашият портфейл: цветът е най-лошият от показателите (виж portfolio.js).
function portfolioSignal(p, t) {
  if (!p) return { key: 'portfolio', color: 'grey', note: 'няма данни за имотите' };
  const checks = [];
  const add = (name, value, color, why) => checks.push({ name, value, color, why });
  const lower = (v, amber, red) => (v < red ? 'red' : v < amber ? 'amber' : 'green');
  const higher = (v, amber, red, inclusive) => (inclusive ? (v >= red ? 'red' : v >= amber ? 'amber' : 'green')
    : (v > red ? 'red' : v > amber ? 'amber' : 'green'));
  add('occupancy', p.occupancy_pct, lower(p.occupancy_pct, t.occupancy_amber, t.occupancy_red), 'заетостта е ниска');
  if (p.dscr !== null) add('dscr', p.dscr, lower(p.dscr, t.dscr_amber, t.dscr_red), 'наемите едва покриват вноските');
  if (p.relets.avg_rent_change_pct !== null) {
    add('relet_rent', p.relets.avg_rent_change_pct, lower(p.relets.avg_rent_change_pct, t.relet_rent_amber, t.relet_rent_red), 'наемът при нов наемател пада');
  }
  if (p.relets.avg_days !== null) add('vacancy_days', p.relets.avg_days, higher(p.relets.avg_days, t.vacancy_days_amber, t.vacancy_days_red), 'имотите стоят празни по-дълго');
  if (p.overdue.pct !== null) add('overdue', p.overdue.pct, higher(p.overdue.pct, t.overdue_amber, t.overdue_red, true), 'има просрочени наеми');
  const color = checks.some(c => c.color === 'red') ? 'red' : checks.some(c => c.color === 'amber') ? 'amber' : 'green';
  return {
    key: 'portfolio', color, ...p, checks,
    drivers: color === 'green' ? [] : checks.filter(c => c.color === color).map(c => c.why),
    note: p.relets.n === 0 ? 'няма смяна на наемател за последните 12 месеца' : null,
  };
}

function unemploymentSignal(rows, t) {
  const s = byPeriod(rows);
  const cur = last(s);
  if (!cur) return { key: 'unemployment', color: 'grey', note: 'няма данни' };
  const prevPeriod = `${Number(cur.period.slice(0, 4)) - 1}${cur.period.slice(4)}`;
  const prev = s.find(r => r.period === prevPeriod) || null;
  const value = Number(cur.value);
  const change = prev ? r2(value - Number(prev.value)) : null;
  let color;
  if (value >= t.red_level || (change !== null && change > t.red_yoy_change)) color = 'red';
  else if (change === null) color = 'amber';
  else color = change > t.amber_yoy_change ? 'amber' : 'green';
  return {
    key: 'unemployment', color, value, period: cur.period, source: cur.source,
    prev: prev ? Number(prev.value) : null, prev_period: prevPeriod, change,
    note: prev ? null : 'няма данни за сравнение',
  };
}

const REGIME = {
  normal: { label: 'Нормален режим', action: 'Сделките вървят по обичайните правила.' },
  caution: { label: 'Внимание', action: 'Нови сделки само далеч под пазара.' },
  pause: { label: 'Пауза на покупките', action: 'Пауза на покупките — пази кеш.' },
};

const AMBER_WHY = {
  euribor_6m: 'лихвата расте',
  housing_loans: 'търсенето на жилищни кредити спада',
  unemployment: 'безработицата расте',
  spread: 'наемната доходност едва покрива лихвата',
};
const RED_WHY = {
  euribor_6m: 'лихвата е висока',
  housing_loans: 'търсенето на жилищни кредити рязко пада',
  unemployment: 'безработицата е висока или расте бързо',
  spread: 'кредитът струва повече, отколкото носи имотът',
};
// Портфейлът казва и защо (кой показател го оцвети).
const why = (s, table) => (s.key === 'portfolio' ? `в портфейла: ${(s.drivers || []).join(', ')}` : table[s.key]);

function conclusion(list, redCount, amberCount) {
  const n = (k) => (k === 1 ? 'един' : k === 2 ? 'два' : k === 3 ? 'три' : k === 4 ? 'четири' : k === 5 ? 'пет' : String(k));
  const head = redCount === 0 ? 'няма червени сигнали' : `${n(redCount)} ${redCount === 1 ? 'червен сигнал' : 'червени сигнала'}`;
  const amb = amberCount === 0 ? 'нито един жълт' : `${n(amberCount)} ${amberCount === 1 ? 'жълт' : 'жълти'}`;
  const reasons = [
    ...list.filter(s => s.color === 'red').map(s => why(s, RED_WHY)),
    ...list.filter(s => s.color === 'amber' && (!s.note || s.key === 'portfolio')).map(s => why(s, AMBER_WHY)),
  ].filter(Boolean);
  const tone = redCount === 0 && amberCount === 0 ? 'Пазарът е стабилен.'
    : redCount === 0 ? `Пазарът е стабилен, но ${reasons.join(' и ') || 'има непълни данни'}.`
    : `Внимание: ${reasons.join(', ')}.`;
  return `${head[0].toUpperCase()}${head.slice(1)}, ${amb}. ${tone}`;
}

// portfolio = portfolioStats(db) (или null) — без него „Доходност − лихва“ ползва
// само ръчната доходност, а „Нашият портфейл“ е сив (не се брои).
function computeSignals(series, cfg, { portfolio = null } = {}) {
  const euribor = euriborSignal(series.euribor_6m, cfg.euribor_6m);
  const loans = loansSignal(series.housing_loans, cfg.housing_loans);
  const unemployment = unemploymentSignal(series.unemployment_bg, cfg.unemployment);
  const spread = spreadSignal(series, cfg.spread, portfolio);
  const port = portfolioSignal(portfolio, cfg.portfolio);
  const list = [euribor, loans, unemployment, spread, port];
  const redCount = list.filter(s => s.color === 'red').length;
  const amberCount = list.filter(s => s.color === 'amber').length;
  const regimeKey = redCount >= cfg.rule.pause_if_red_count_gte ? 'pause' : redCount >= 1 ? 'caution' : 'normal';
  return {
    signals: { euribor_6m: euribor, housing_loans: loans, unemployment, spread, portfolio: port },
    red_count: redCount, amber_count: amberCount,
    index: { regime: regimeKey, ...REGIME[regimeKey], conclusion: conclusion(list, redCount, amberCount) },
  };
}

module.exports = { computeSignals, euriborSignal, loansSignal, unemploymentSignal, spreadSignal, portfolioSignal, marketTrend, REGIME };
