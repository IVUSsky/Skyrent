// Нашият портфейл — показателите от самия Skyrent (без външен източник).
//
//   Заетост          отдадени (статус ✅) / активни имоти (lifecycle_stage = active)
//   Покритие (DSCR)  месечни наеми на отдадените / месечни вноски по всички кредити
//   Смяна наемател   за последните 12 месеца: празни дни между прекратения договор и
//                    следващия за същия имот + промяна на наема (лева → евро по 1,95583)
//   Просрочени       неплатени фактури за наем за минали месеци, % от месечните наеми
//   Доходност        годишни наеми / пазарна оценка (market_val) на отдадените имоти
//
// Фактурите са от 05.2026 насам — в евро. Подновяване на договор със същия
// наемател (старият не е прекратен) не се брои за смяна.
const EUR_BGN = 1.95583;
const r1 = (n) => Math.round(n * 10) / 10;
const r2 = (n) => Math.round(n * 100) / 100;
const toEur = (amount, currency) => (/^(BGN|лв)/i.test(String(currency || '')) ? Number(amount) / EUR_BGN : Number(amount));
const ymd = (d) => d.toISOString().slice(0, 10);

function safeAll(db, sql, ...args) {
  try { return db.prepare(sql).all(...args); } catch (_) { return null; }
}

function portfolioStats(db, today = new Date()) {
  const props = safeAll(db, `SELECT id, "статус" AS status, "наем" AS rent, market_val, lifecycle_stage FROM properties`);
  if (!props) return null;
  const active = props.filter(p => !p.lifecycle_stage || p.lifecycle_stage === 'active');
  if (!active.length) return null;
  const let_ = active.filter(p => p.status === '✅');
  const rentRoll = let_.reduce((a, p) => a + (Number(p.rent) || 0), 0);

  const valued = let_.filter(p => Number(p.rent) > 0 && Number(p.market_val) > 0);
  const yieldMarket = valued.length
    ? r2(valued.reduce((a, p) => a + Number(p.rent), 0) * 12 / valued.reduce((a, p) => a + Number(p.market_val), 0) * 100)
    : null;

  const loans = safeAll(db, `SELECT "вноска" AS payment, currency FROM loans`) || [];
  const debtService = loans.reduce((a, l) => a + (Number(l.payment) ? toEur(l.payment, l.currency) : 0), 0);

  // Смени на наемател за последните 12 месеца
  const since = ymd(new Date(Date.UTC(today.getFullYear() - 1, today.getMonth(), today.getDate())));
  const contracts = safeAll(db, `SELECT property_id, status, start_date, end_date, terminated_at, monthly_rent, currency
    FROM contracts WHERE (kind IS NULL OR kind != 'интернет') AND property_id IS NOT NULL AND start_date IS NOT NULL
    ORDER BY property_id, start_date`) || [];
  const byProp = {};
  for (const c of contracts) (byProp[c.property_id] = byProp[c.property_id] || []).push(c);
  const relets = [];
  for (const list of Object.values(byProp)) {
    for (let i = 1; i < list.length; i++) {
      const prev = list[i - 1], cur = list[i];
      if (cur.start_date < since || cur.start_date > ymd(today)) continue;
      const ended = prev.terminated_at || prev.status === 'terminated';
      const end = (prev.terminated_at || prev.end_date || '').slice(0, 10);
      if (!ended || !end) continue;                     // подновяване, не смяна
      const days = Math.max(0, Math.round((Date.parse(cur.start_date) - Date.parse(end)) / 864e5));
      const a = toEur(prev.monthly_rent, prev.currency), b = toEur(cur.monthly_rent, cur.currency);
      relets.push({ start: cur.start_date, days, change_pct: a > 0 && b > 0 ? (b / a - 1) * 100 : null });
    }
  }
  const withChange = relets.filter(r => r.change_pct !== null);

  // Просрочени наеми: неплатени фактури за минали месеци
  const month = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}`;
  const overdue = safeAll(db, `SELECT total FROM rent_invoices
    WHERE type = 'invoice' AND product = 'наем' AND paid_at IS NULL AND month < ?`, month) || [];
  const overdueAmount = overdue.reduce((a, i) => a + (Number(i.total) || 0), 0);

  return {
    active: active.length,
    let: let_.length,
    occupancy_pct: r1(let_.length / active.length * 100),
    rent_roll: r2(rentRoll),
    debt_service: r2(debtService),
    dscr: debtService > 0 ? r2(rentRoll / debtService) : null,
    yield_market: yieldMarket,
    yield_n: valued.length,
    relets: {
      n: relets.length,
      avg_days: relets.length ? r1(relets.reduce((a, r) => a + r.days, 0) / relets.length) : null,
      avg_rent_change_pct: withChange.length ? r1(withChange.reduce((a, r) => a + r.change_pct, 0) / withChange.length) : null,
    },
    overdue: {
      count: overdue.length,
      amount: r2(overdueAmount),
      pct: rentRoll > 0 ? r1(overdueAmount / rentRoll * 100) : null,
    },
  };
}

module.exports = { portfolioStats, toEur };
