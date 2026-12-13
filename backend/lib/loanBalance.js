// Остатък по кредит към днес по погасителния план (анюитет):
//   B(k) = B0·(1+r)^k − PMT·((1+r)^k − 1)/r
// B0 = въведеният остатък към balance_date, r = месечна лихва, k = изминали месеци.
// Въведеният `остатък` е снимка към balance_date и не се обновява сам — всяка
// сума „дълг" трябва да минава оттук, иначе стои замръзнала (12.2026: метриките,
// годишният отчет и личният бюджет показваха остатъка от април).

function calcCurrentBalance(остатък, вноска, лихва, balance_date, now = new Date()) {
  if (!остатък || !вноска || !лихва || !balance_date) return остатък || 0;
  const r = лихва / 100 / 12;
  const from = new Date(balance_date);
  const k = Math.max(0,
    (now.getFullYear() - from.getFullYear()) * 12 +
    (now.getMonth() - from.getMonth())
  );
  if (k === 0) return остатък;
  if (r === 0) return Math.max(0, остатък - вноска * k);
  const factor = Math.pow(1 + r, k);
  return Math.max(0, Math.round((остатък * factor - вноска * (factor - 1) / r) * 100) / 100);
}

// Ред от таблица loans → остатък днес.
const loanBalanceNow = (l, now) => calcCurrentBalance(l['остатък'], l['вноска'], l['лихва'], l['balance_date'], now);

module.exports = { calcCurrentBalance, loanBalanceNow };
