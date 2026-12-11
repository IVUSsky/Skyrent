// Известяване САМО при смяна на цвета на сигнал, или при нова стойност на
// EURIBOR в двете седмици преди преизчисляването на ипотеките (1–15 януари и
// 1–15 юли). Последното състояние се пази в settings → market_signals_state.

const STATE_KEY = 'market_signals_state';
const NAMES = {
  euribor_6m: 'EURIBOR 6M', housing_loans: 'Нови жилищни кредити', unemployment: 'Безработица',
  spread: 'Доходност − лихва', portfolio: 'Нашият портфейл',
};
const COLOR_BG = { green: 'зелено', amber: 'жълто', red: 'червено', grey: 'няма данни' };
const ICON = { green: '🟢', amber: '🟡', red: '🔴', grey: '⚪' };

function stateOf(result) {
  const s = result.signals;
  return {
    colors: Object.fromEntries(Object.keys(NAMES).filter(k => s[k]).map(k => [k, s[k].color])),
    regime: result.index.regime,
    euribor_period: s.euribor_6m.period || null,
  };
}

const inResetWindow = (d) => (d.getMonth() === 0 || d.getMonth() === 6) && d.getDate() <= 15;

// Причините за известие (празно = мълчим). Първото изпълнение само запомня.
function changesToNotify(prev, cur, today = new Date()) {
  if (!prev || !prev.colors) return [];
  const out = [];
  for (const k of Object.keys(NAMES)) {
    const a = prev.colors[k], b = cur.colors[k];
    if (a && b && a !== b) out.push(`${NAMES[k]}: ${ICON[a]} ${COLOR_BG[a]} → ${ICON[b]} ${COLOR_BG[b]}`);
  }
  if (cur.euribor_period && prev.euribor_period && cur.euribor_period > prev.euribor_period && inResetWindow(today)) {
    out.push(`Нова стойност на EURIBOR (${cur.euribor_period}) преди преизчисляването на ипотеките на 15 ${today.getMonth() === 0 ? 'януари' : 'юли'}`);
  }
  return out;
}

function readState(db) {
  try { const r = db.prepare('SELECT value FROM settings WHERE key=?').get(STATE_KEY); return r ? JSON.parse(r.value) : null; }
  catch (_) { return null; }
}
function saveState(db, state) {
  db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(STATE_KEY, JSON.stringify({ ...state, at: new Date().toISOString() }));
}

module.exports = { STATE_KEY, NAMES, COLOR_BG, ICON, stateOf, changesToNotify, readState, saveState, inResetWindow };
