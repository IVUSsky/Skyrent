// Личен бюджет за период: доходи, лични разходи, капиталови потоци.
// Ползва се от GET /api/personal/summary и /summary/timeline (един и същ сметач,
// иначе графиката и картите се разминават).
//
// Всичко е В ЕВРО. Записите до 2026 са в лева (BGN), след това в евро — до
// 12.2026 сумите се събираха сурово и юнската заплата, записана като 29 764 лв,
// се броеше за 29 764 €; цялата 2025 г. — също.
//
// Доход = personal_income (заплати, личен наем по сметка, дивиденти…)
//       + наем В БРОЙ по личните имоти (ръчните записи без импорт сесия за имот
//         с rent_channel='cash' — те никога не минават през банката).
// Разходи = личните Дт по сметките + ръчните лични разходи без банков ред —
//           БЕЗ капиталовите (вноски, инвестиции, ремонт) и неутралните
//           (заем към Скай, вътрешен превод, получен кредит), които се връщат отделно.

const RATE = 1.95583;
const toEur = (amount, currency, date) => {
  const cur = String(currency || (String(date || '') < '2026-01-01' ? 'BGN' : 'EUR')).toUpperCase();
  const v = Number(amount) || 0;
  return cur === 'BGN' ? v / RATE : v;
};
const r2 = n => Number((Number(n) || 0).toFixed(2));

// Дт категории, които НЕ са лични разходи (капитал/кредити/инвестиции).
const NOT_PERSONAL_EXPENSE = ['вноска', 'заем_sky', 'заем_антон', 'инвестиция', 'благородни метали',
  'ремонт', 'ремонт д', 'нап_ддс', 'вътрешен_превод', 'кредит_получен'];
// Неутрални — пари, които само минават (кредит → Скай, между собствени сметки).
const BALANCE_NEUTRAL = ['заем_sky', 'заем_антон', 'кредит_получен', 'вътрешен_превод'];

function groupEur(rows, keyOf) {
  const m = new Map();
  for (const r of rows) {
    const k = keyOf(r);
    const e = m.get(k) || { total: 0, count: 0 };
    e.total += toEur(r.amount, r.currency, r.date);
    e.count += 1;
    m.set(k, e);
  }
  return m;
}

function personalSummary(db, { from, to, label }) {
  // ── Доходи ─────────────────────────────────────────────────────────────
  const income = db.prepare(`SELECT тип, сума AS amount, валута AS currency, дата AS date
                             FROM personal_income WHERE дата BETWEEN ? AND ?`).all(from, to);
  const incMap = groupEur(income, r => r.тип || 'друго');

  // Наем в брой по личните имоти (кирилските сравнения — в JS, не в SQL)
  let cash = [];
  try {
    cash = db.prepare(`SELECT t.сума AS amount, t.currency, t.дата AS date, t.operation, t.категория, p.rent_channel
                       FROM transactions t JOIN properties p ON p.id = t.property_id
                       WHERE t.session_id IS NULL AND t.дата BETWEEN ? AND ?`).all(from, to)
      .filter(r => r.operation === 'Кт' && r.категория === 'наем' && r.rent_channel === 'cash');
  } catch (_) { cash = []; }
  if (cash.length) {
    const c = groupEur(cash, () => 'наем_брой').get('наем_брой');
    incMap.set('наем_брой', c);
  }
  const incomeByType = [...incMap.entries()]
    .map(([тип, v]) => ({ тип, валута: 'EUR', total: r2(v.total), count: v.count }))
    .sort((a, b) => b.total - a.total);

  // ── Изходящи ───────────────────────────────────────────────────────────
  const out = db.prepare(`SELECT категория, сума AS amount, currency, дата AS date, operation, scope
                          FROM transactions WHERE scope='personal' AND дата BETWEEN ? AND ?`).all(from, to)
    .filter(r => r.operation === 'Дт');
  const manual = db.prepare(`SELECT expense_category AS категория, amount, currency,
                                    COALESCE(invoice_date, месец || '-01') AS date
                             FROM expense_invoices
                             WHERE scope='personal' AND bank_tx_id IS NULL
                               AND (invoice_date BETWEEN ? AND ?
                                    OR (invoice_date IS NULL AND месец BETWEEN ? AND ?))`)
    .all(from, to, from.slice(0, 7), to.slice(0, 7));
  const outMap = groupEur([...out, ...manual], r => r.категория || '—');
  const allOutflows = [...outMap.entries()]
    .map(([cat, v]) => ({ expense_category: cat, currency: 'EUR', total: r2(v.total), count: v.count }))
    .sort((a, b) => b.total - a.total);

  const expensesByCat = allOutflows.filter(r => !NOT_PERSONAL_EXPENSE.includes(r.expense_category) && !BALANCE_NEUTRAL.includes(r.expense_category));
  const capitalByCat = allOutflows.filter(r => NOT_PERSONAL_EXPENSE.includes(r.expense_category) && !BALANCE_NEUTRAL.includes(r.expense_category));
  const neutralByCat = allOutflows.filter(r => BALANCE_NEUTRAL.includes(r.expense_category));

  const sum = rows => rows.reduce((s, r) => s + (Number(r.total) || 0), 0);
  const incomeTotal = sum(incomeByType);
  const expenseTotal = sum(expensesByCat);
  const capitalTotal = sum(capitalByCat);
  const neutralTotal = sum(neutralByCat);
  const loanPayments = sum(capitalByCat.filter(r => r.expense_category === 'вноска'));
  const cashflow = incomeTotal - expenseTotal;
  const realFree = incomeTotal - expenseTotal - capitalTotal;

  const settingsRow = db.prepare("SELECT value FROM settings WHERE key='savings_target_pct'").get();
  const targetPct = settingsRow ? Number(settingsRow.value) || 0 : 30;
  const savingsRate = incomeTotal > 0 ? r2((cashflow / incomeTotal) * 100) : null;

  // ── Инвестирано за периода ────────────────────────────────────────────
  const one = (sql, ...p) => { try { return db.prepare(sql).get(...p) || {}; } catch (_) { return {}; } };
  const gold = one(`SELECT SUM(обща_сума) AS total, COUNT(*) AS count FROM gold_investments
                    WHERE дата BETWEEN ? AND ? AND тип='покупка' AND метал='gold'`, from, to);
  const silver = one(`SELECT SUM(обща_сума) AS total, COUNT(*) AS count FROM gold_investments
                      WHERE дата BETWEEN ? AND ? AND тип='покупка' AND метал='silver'`, from, to);
  const bulgar = one(`SELECT SUM(сума) AS total, COUNT(*) AS count FROM bulgar_transactions
                      WHERE дата BETWEEN ? AND ? AND тип='влог'`, from, to);
  const brokerRows = db.prepare(`SELECT сума AS amount, currency, дата AS date, operation, категория
                                 FROM transactions WHERE дата BETWEEN ? AND ?`).all(from, to)
    .filter(r => r.operation === 'Дт' && r.категория === 'инвестиция');
  const broker = { total: brokerRows.reduce((s, r) => s + toEur(r.amount, r.currency, r.date), 0), count: brokerRows.length };
  const invBreakdown = [
    { източник: 'Bulgar Capital', сума: bulgar.total || 0, брой: bulgar.count || 0 },
    { източник: 'Злато', сума: gold.total || 0, брой: gold.count || 0 },
    { източник: 'Сребро', сума: silver.total || 0, брой: silver.count || 0 },
    { източник: 'Брокери (T212/др.)', сума: broker.total || 0, брой: broker.count || 0 },
  ].filter(b => b.сума > 0);
  const invested = invBreakdown.reduce((s, b) => s + b.сума, 0);

  return {
    период: { from, to, label },
    месец: label,
    доход_общо: r2(incomeTotal),
    разходи_общо: r2(expenseTotal),
    капитал_общо: r2(capitalTotal),
    неутрален_общо: r2(neutralTotal),
    вноски_общо: r2(loanPayments),
    нетен_cashflow: r2(cashflow),
    реално_свободно: r2(realFree),
    доход_по_тип: incomeByType,
    разходи_по_категория: expensesByCat,
    капитал_по_категория: capitalByCat,
    неутрален_по_категория: neutralByCat,
    savings: {
      rate_pct: savingsRate,
      target_pct: targetPct,
      нужна_сума: r2((incomeTotal * targetPct) / 100),
      свободно_за_инвестиране: r2(cashflow),
      дисциплина: savingsRate !== null ? (savingsRate >= targetPct ? 'над цел' : 'под цел') : null,
    },
    инвестирано_месец: r2(invested),
    инвестирано_по_източник: invBreakdown.map(b => ({ ...b, сума: r2(b.сума) })),
  };
}

// Последните N месеца (вкл. текущия) → точки за графиката.
function personalTimeline(db, months, today = new Date()) {
  const n = Math.min(60, Math.max(1, Number(months) || 12));
  const pad = x => String(x).padStart(2, '0');
  const list = [];
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(today.getFullYear(), today.getMonth() - i, 1);
    const ym = `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
    const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
    const s = personalSummary(db, { from: `${ym}-01`, to: `${ym}-${pad(last)}`, label: ym });
    list.push({
      месец: ym,
      доход: s.доход_общо,
      разход: s.разходи_общо,
      вноски: s.вноски_общо,
      нетно: r2(s.доход_общо - s.разходи_общо),
      след_вноски: r2(s.доход_общо - s.разходи_общо - s.вноски_общо),
    });
  }
  return list;
}

module.exports = { personalSummary, personalTimeline, toEur, NOT_PERSONAL_EXPENSE, BALANCE_NEUTRAL };
