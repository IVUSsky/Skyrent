// Сверка на подадените в НАП дневници с данните в Skyrent. Чисти функции.
//
//  • Продажби — всеки документ от дневника срещу издадените фактури/КИ в
//    Skyrent по номер (само цифрите, без водещите нули), с основа и ДДС; и
//    обратното — фактура в Skyrent, която я няма в дневника (най-опасното).
//  • Покупки — по номер на фактурата (ако разходът в Skyrent го има), иначе
//    по плащане от фирмената сметка: сума = основа + ДДС, от 10 дни преди до
//    60 дни след датата на документа, точно едно такова плащане. И обратното —
//    разходна фактура с ДДС в Skyrent, която я няма в никой качен дневник
//    (неползван данъчен кредит).
//  • Плащането към НАП — „ефективно внесен" ДДС (01-71) срещу плащане от
//    фирмената сметка до 60 дни след месеца.
//
// Валутата: всичко се сравнява във валутата на периода — до 12.2025 лева,
// от 01.2026 евро (така са и декларациите, и издадените фактури в Skyrent).
// Разходите и банката носят своята валута и се превръщат по 1.95583.

const { DOC_TYPES, SALES_EXCL, PURCH_EXCL } = require('./vatFiles');

const RATE = 1.95583;
const TOL = 0.02;
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

const numKey = (s) => String(s || '').replace(/\D/g, '').replace(/^0+/, '');
const ymOf = (period) => `${String(period).slice(0, 4)}-${String(period).slice(4, 6)}`;
const periodOf = (ym) => String(ym).replace('-', '');
const periodCurrency = (period) => (String(period).replace('-', '') < '202601' ? 'BGN' : 'EUR');
// Сума от валута `from` във валутата на периода.
const inCur = (v, from, period) => {
  const to = periodCurrency(period);
  const n = Number(v) || 0;
  if (!from || from === to) return r2(n);
  return r2(to === 'EUR' ? n / RATE : n * RATE);
};
const txCur = (t) => t.currency || (String(t.дата || '') < '2026-01-01' ? 'BGN' : 'EUR');
// „дд/мм/гггг" → „гггг-мм-дд"
const isoDate = (s) => {
  const m = String(s || '').match(/^(\d\d)\/(\d\d)\/(\d{4})$/);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : null;
};
const addDays = (iso, n) => {
  const d = new Date(iso + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const monthEnd = (ym) => {
  const [y, m] = ym.split('-').map(Number);
  return `${ym}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`;
};
const near = (a, b) => Math.abs(r2(a) - r2(b)) <= TOL;

// ─── Продажби ──────────────────────────────────────────────────────────────
function salesRow(r) {
  return {
    n: r['02-03'], type: r['02-04'], type_label: DOC_TYPES[r['02-04']] || `вид ${r['02-04']}`,
    number: r['02-05'], date: isoDate(r['02-06']), cp_id: r['02-07'], cp_name: r['02-08'], what: r['02-09'],
    base: r2(r['02-10']), vat: r2(r['02-20']), in_totals: !SALES_EXCL.has(r['02-04']),
  };
}

const skyInvoice = (inv) => {
  const sign = inv.type === 'credit_note' ? -1 : 1;
  return {
    id: inv.id, number: inv.invoice_number, type: inv.type, date: String(inv.doc_date || '').slice(0, 10),
    base: r2(sign * (Number(inv.amount) || 0)), vat: r2(sign * (Number(inv.vat_amount) || 0)),
    recipient: inv.recipient_name || inv.tenant_name || '', property: inv.property_address || '',
  };
};

// invoices — фактурите/КИ в Skyrent за месеца (lib/vatSummary.vatRows);
// elsewhere — Map(numKey → фактура) с всички останали в Skyrent (документ от
// дневника, който в Skyrent е с дата в друг месец); otherLedgers — { 'ГГГГММ':
// Set(numKey) } от другите качени месеци (къде е „липсващата" фактура).
function reconcileSales({ ledger = [], invoices = [], elsewhere = new Map(), otherLedgers = {} }) {
  const byKey = new Map();
  for (const inv of invoices) {
    const k = numKey(inv.invoice_number);
    if (k) byKey.set(k, inv);
  }
  const used = new Set();
  const rows = ledger.map(raw => {
    const row = salesRow(raw);
    if (!['01', '02', '03'].includes(row.type)) return { ...row, status: 'other' };
    const k = numKey(row.number);
    const inv = byKey.get(k);
    if (!inv) {
      const far = elsewhere.get(k);
      return far ? { ...row, status: 'other_month', sky: skyInvoice(far) } : { ...row, status: 'only_ledger' };
    }
    used.add(inv.id);
    const sky = skyInvoice(inv);
    const ok = near(sky.base, row.base) && near(sky.vat, row.vat);
    return { ...row, status: ok ? 'ok' : 'diff', sky };
  });
  const missing = invoices.filter(inv => !used.has(inv.id)).map(inv => {
    const k = numKey(inv.invoice_number);
    const found = Object.entries(otherLedgers).find(([, set]) => set.has(k));
    return { ...skyInvoice(inv), in_period: found ? found[0] : null };
  });
  return { rows, missing, counts: countBy(rows, missing) };
}

// ─── Покупки ───────────────────────────────────────────────────────────────
function purchRow(r) {
  const base = r['03-30'] + r['03-31'] + r['03-32'] + r['03-44'];
  const vat = r['03-41'] + r['03-42'];
  return {
    n: r['03-04'], type: r['03-05'], type_label: DOC_TYPES[r['03-05']] || `вид ${r['03-05']}`,
    number: r['03-06'], date: isoDate(r['03-07']), cp_id: r['03-08'], cp_name: r['03-09'], what: r['03-10'],
    base: r2(base), vat: r2(vat), total: r2(base + vat), credit: r2(r['03-41'] + r['03-42']),
    in_totals: !PURCH_EXCL.has(r['03-05']),
  };
}

const STOP = new Set(['EOOD', 'ЕООД', 'OOD', 'ООД', 'LTD', 'BULGARIA', 'БЪЛГАРИЯ', 'ЕАД', 'EAD']);
const words = (s) => new Set(String(s || '').toUpperCase().replace(/[^A-ZА-Я0-9 ]/g, ' ').split(/\s+/)
  .filter(w => w.length >= 4 && !STOP.has(w)));
const sharesWord = (a, b) => { const B = words(b); for (const w of words(a)) if (B.has(w)) return true; return false; };

const skyExpense = (e, period) => ({
  id: e.id, number: e.invoice_number || '', date: e.invoice_date || '', supplier: e.supplier_name || '',
  eik: e.supplier_eik || '', currency: e.currency || '',
  base: e.amount_no_vat != null ? inCur(e.amount_no_vat, e.currency, period) : null,
  vat: e.vat_amount != null ? inCur(e.vat_amount, e.currency, period) : null,
  total: inCur(e.amount, e.currency, period),
});

// expenses — фирмените разходни фактури (с номер), от които търсим; bank — Дт
// движения по фирмените сметки; otherLedgers — { 'ГГГГММ': Set(numKey) } от
// дневниците на покупките на другите качени месеци.
function reconcilePurchases({ period, ledger = [], expenses = [], bank = [], otherLedgers = {} }) {
  const byNum = new Map();
  for (const e of expenses) {
    const k = numKey(e.invoice_number);
    if (!k) continue;
    if (!byNum.has(k)) byNum.set(k, []);
    byNum.get(k).push(e);
  }
  const usedExp = new Set();
  const rows = ledger.map(raw => {
    const row = purchRow(raw);
    const cands = (byNum.get(numKey(row.number)) || []).filter(x => !usedExp.has(x.id));
    const eik = numKey(row.cp_id);
    const e = cands.find(x => numKey(x.supplier_eik) && numKey(x.supplier_eik) === eik)
      || (cands.length === 1 && !numKey(cands[0].supplier_eik) ? cands[0] : null);
    if (e) {
      usedExp.add(e.id);
      const sky = skyExpense(e, period);
      const ok = near(sky.total, row.total) && (sky.vat == null || near(sky.vat, row.vat));
      return { ...row, status: ok ? 'ok' : 'diff', sky };
    }
    return { ...row, status: row.type === '09' ? 'protocol' : 'none' };
  });
  // Второ минаване — по плащане: едно плащане — един документ. Ако плащането
  // е вързано в Skyrent към разходна фактура (bank_tx_id), показваме и нея.
  const usedTx = new Set();
  const expByTx = new Map(expenses.filter(e => e.bank_tx_id).map(e => [e.bank_tx_id, e]));
  for (const row of rows) {
    if (row.status !== 'none' || !row.date || !(row.total > 0)) continue;
    const from = addDays(row.date, -10), to = addDays(row.date, 60);
    let c = bank.filter(t => !usedTx.has(t.id) && t.operation === 'Дт' && t.дата >= from && t.дата <= to
      && near(inCur(t.сума, txCur(t), period), row.total));
    if (c.length > 1) {
      const named = c.filter(t => sharesWord(`${t.контрагент} ${t.основание}`, row.cp_name));
      if (named.length) c = named;
    }
    if (c.length === 1) {
      const t = c[0];
      usedTx.add(t.id);
      row.status = 'bank';
      row.bank = { id: t.id, date: t.дата, who: t.контрагент || '', text: t.основание || '', amount: inCur(t.сума, txCur(t), period) };
      const e = expByTx.get(t.id);
      if (e && !usedExp.has(e.id)) { usedExp.add(e.id); row.sky = skyExpense(e, period); }
    } else if (c.length > 1) {
      row.status = 'bank_many';
    }
  }
  // Разходни фактури с ДДС от месеца, които ги няма в дневника.
  const ym = ymOf(period);
  const inLedger = new Set(rows.map(r => numKey(r.number)));
  const missing = expenses
    .filter(e => !usedExp.has(e.id) && Number(e.vat_amount) > 0 && String(e.invoice_date || '').slice(0, 7) === ym
      && !inLedger.has(numKey(e.invoice_number)))
    .map(e => {
      const k = numKey(e.invoice_number);
      const found = Object.entries(otherLedgers).find(([, set]) => set.has(k));
      return { ...skyExpense(e, period), in_period: found ? found[0] : null };
    });
  return { rows, missing, counts: countBy(rows, missing) };
}

function countBy(rows, missing) {
  const c = { total: rows.length, missing: missing.filter(m => !m.in_period).length, moved: missing.filter(m => m.in_period).length };
  for (const r of rows) c[r.status] = (c[r.status] || 0) + 1;
  return c;
}

// ─── Плащането към НАП ─────────────────────────────────────────────────────
const NAP_RE = /НАП|ДДС|ЗДДС|БЮДЖЕТ|NAP|VAT/i;

function vatPayment({ period, decl, bank = [] }) {
  if (!decl) return { status: 'no_decl' };
  const ym = ymOf(period);
  const payable = r2(decl['01-50']);
  const refund = r2(decl['01-60']);
  const offset = r2(decl['01-70']);
  const due = r2(decl['01-71']) || r2(payable - offset);
  const deadline = addDays(monthEnd(ym), 14);
  const base = { payable, refund, offset, due, deadline };
  if (refund > 0) return { ...base, status: 'refund' };
  if (!(payable > 0)) return { ...base, status: 'nothing' };
  if (!(due > 0)) return { ...base, status: 'offset' };
  const from = addDays(monthEnd(ym), 1), to = addDays(monthEnd(ym), 60);
  let c = bank.filter(t => t.operation === 'Дт' && t.дата >= from && t.дата <= to && near(inCur(t.сума, txCur(t), period), due));
  if (c.length > 1) {
    const nap = c.filter(t => /ддс/i.test(t.категория || '') || NAP_RE.test(`${t.контрагент} ${t.основание}`));
    if (nap.length) c = nap;
  }
  if (!c.length) return { ...base, status: 'not_found' };
  const t = c[0];
  return { ...base, status: 'paid', paid: { id: t.id, date: t.дата, amount: inCur(t.сума, txCur(t), period), who: t.контрагент || '', text: t.основание || '' } };
}

// Обобщение на декларацията — клетките, които показваме, във валутата на периода.
function declSummary(period, d) {
  if (!d) return null;
  const e = (k) => r2(d[k]);
  return {
    vat_id: d['00-01'], name: d['00-02'], filer: d['00-04'],
    docs_sales: Math.round(d['00-05']), docs_purch: Math.round(d['00-06']),
    sales_base: e('01-01'), sales_vat: e('01-20'),
    base20: e('01-11'), vat20: e('01-21'), base9: e('01-13'), vat9: e('01-24'),
    base0: r2(e('01-14') + e('01-15') + e('01-16')), exempt: e('01-19'), services_eu: e('01-17'),
    reverse_vat: e('01-22'), purch_no_credit: e('01-30'),
    purch_base_full: e('01-31'), purch_vat_full: e('01-41'),
    purch_base_part: e('01-32'), purch_vat_part: e('01-42'), annual_corr: e('01-43'), coef: d['01-33'],
    credit: e('01-40'), payable: e('01-50'), refund: e('01-60'), offset: e('01-70'), paid: e('01-71'),
    currency: periodCurrency(period),
  };
}

module.exports = {
  reconcileSales, reconcilePurchases, vatPayment, declSummary,
  numKey, ymOf, periodOf, periodCurrency, inCur, isoDate, monthEnd, addDays,
};
