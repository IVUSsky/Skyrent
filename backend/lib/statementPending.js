// Висящи движения: вече са в базата (от xlsx — там ги има веднага), но банката
// още не ги е осчетоводила, затова ги няма в PDF извлечението и не са в крайното
// му салдо. Салдото „по извлечение" ги брои като непохарчени.
//
// Пример (13.12.2026, неделя): извлечението на личната сметка към 13.12 няма
// 7 картови авторизации от 11–13.12 (124,86 €) и превода от 145 € от 13.12;
// на фирмената — авторизацията за 54,40 € в Технополис. Сборът беше надценен
// с 324,26 €, а проверката на историята срещу началното салдо падаше.
//
// При запис на PDF с крайно салдо и период: редовете на същата сметка от ДРУГИ
// сесии, датирани в последните 7 дни на периода, които нито един ред от
// извлечението не е „покрил" (не е разпознат като същото движение), са висящи.
// Пазят се в import_sessions.pending_json; салдото от това извлечение ги вади.
// Само ако извлечението е пълно (начално + движения = крайно) — иначе може да
// липсват редове от разчитането и „висящи" биха били измислени.
// Когато банката ги осчетоводи, идват в следващото извлечение и то става котва
// без тях — старият списък вече не се ползва.

const WINDOW_DAYS = 7;
const effDate = t => String(t.вальор || t.дата || '').slice(0, 10);
const addDays = (iso, n) => new Date(Date.parse(iso + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);

// Начално + Кт − Дт = крайно (±0,05) — редовете на извлечението са всичките.
function statementComplete({ opening, closing, rows }) {
  if (opening == null || closing == null || !Array.isArray(rows)) return false;
  const net = rows.reduce((s, t) => s + (t.operation === 'Кт' ? Number(t.сума) || 0 : t.operation === 'Дт' ? -(Number(t.сума) || 0) : 0), 0);
  return Math.abs(Number(opening) + net - Number(closing)) < 0.05;
}

// Датата попада ли в прозореца на висящите: (periodTo − 7 дни, periodTo], и не преди periodFrom.
function inPendingWindow(date, periodFrom, periodTo, windowDays = WINDOW_DAYS) {
  if (!date || !periodTo) return false;
  const to = String(periodTo).slice(0, 10);
  const from = addDays(to, -windowDays);
  return date > from && date <= to && (!periodFrom || date >= String(periodFrom).slice(0, 10));
}

// candidates = редове на сметката от други сесии; covered = id-та, разпознати в извлечението.
function pendingAtClose({ candidates, covered, periodFrom, periodTo, windowDays = WINDOW_DAYS }) {
  const cov = covered instanceof Set ? covered : new Set(covered || []);
  return candidates
    .filter(t => !cov.has(t.id) && inPendingWindow(effDate(t), periodFrom, periodTo, windowDays))
    .map(t => t.id)
    .sort((a, b) => a - b);
}

function parsePending(json) {
  if (!json) return [];
  try { const v = JSON.parse(json); return Array.isArray(v) ? v.filter(x => x != null && x !== '').map(Number).filter(n => Number.isInteger(n) && n > 0) : []; } catch { return []; }
}

module.exports = { statementComplete, inPendingWindow, pendingAtClose, parsePending, WINDOW_DAYS, effDate };
