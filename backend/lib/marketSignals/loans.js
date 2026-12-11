// Вноската по кредитите на Sky Capital при текущия EURIBOR (config → loans).
// Без надбавка (margin) нищо не се смята — казва се какво липсва от договора.

const r2 = (n) => Math.round(n * 100) / 100;

// Анюитетна месечна вноска.
function annuity(principal, ratePct, months) {
  const r = ratePct / 1200;
  if (!months) return null;
  if (r === 0) return principal / months;
  return principal * r / (1 - Math.pow(1 + r, -months));
}

// Следващата дата на преизчисляване (MM-DD) от днес нататък.
function nextReset(resetDates, today = new Date()) {
  const y = today.getFullYear();
  const iso = (d) => d.toISOString().slice(0, 10);
  const todayIso = `${y}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  const cands = [];
  for (const md of resetDates || []) {
    if (!/^\d{2}-\d{2}$/.test(md)) continue;
    for (const yy of [y, y + 1]) cands.push(`${yy}-${md}`);
  }
  return cands.filter(d => d >= todayIso).sort()[0] || null;
}

function loanProjection(loan, euribor, today = new Date()) {
  const missing = [];
  if (loan.margin === null) missing.push('надбавка (margin)');
  if (loan.term_years === null) missing.push('оставащ срок (term_years)');
  if (loan.principal_eur === null) missing.push('главница (principal_eur)');
  const out = {
    name: loan.name, index: loan.index, principal_eur: loan.principal_eur, current_rate: loan.current_rate,
    next_reset: nextReset(loan.reset_dates, today), euribor, missing,
  };
  // Предупреждение от заданието: лихва под самия индекс не може да е „индекс + надбавка".
  if (loan.current_rate !== null && euribor !== null && loan.current_rate < euribor) {
    out.warning = `Сегашната лихва ${loan.current_rate}% е под EURIBOR ${euribor}% — значи е фиксирана/промоционална или на друг индекс. Уточни с банката до кога важи и как се смята след това.`;
  }
  if (loan.margin === null || euribor === null) return out;

  let rate = euribor + loan.margin;
  if (loan.floor !== null) rate = Math.max(rate, loan.floor);
  if (loan.cap !== null) rate = Math.min(rate, loan.cap);
  out.new_rate = r2(rate);
  if (loan.term_years === null || loan.principal_eur === null) return out;

  const n = Math.round(loan.term_years * 12);
  out.new_payment = r2(annuity(loan.principal_eur, out.new_rate, n));
  if (loan.current_rate !== null) {
    out.current_payment = r2(annuity(loan.principal_eur, loan.current_rate, n));
    out.difference = r2(out.new_payment - out.current_payment);
  }
  return out;
}

module.exports = { annuity, nextReset, loanProjection };
