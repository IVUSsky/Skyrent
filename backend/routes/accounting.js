// Счетоводен раздел — преглед и експорт за счетоводителя (и за админа).
//
//   GET /api/accounting/bank?from=&to=          движенията по ФИРМЕНИТЕ сметки
//   GET /api/accounting/bank.csv?from=&to=
//   GET /api/accounting/expenses?from=&to=      фирмените разходни фактури
//   GET /api/accounting/expenses.csv?from=&to=
//   GET /api/accounting/stripe?from=&to=         плащанията през Stripe + преводите към банката
//   GET /api/accounting/stripe.csv?from=&to=     плащанията (бруто/такса/нето/фактура)
//   GET /api/accounting/stripe-payouts.csv?from=&to=  съставът на всеки превод
//   POST /api/accounting/stripe/sync             обнови огледалото от Stripe (само четене там)
//
// Само четене. Личните сметки и личните разходи никога не влизат (виж
// lib/companyTransactions.js). Периодът е по дата (YYYY-MM-DD), включително
// двата края; без период — текущият месец.
const express = require('express');
const { companyTransactions } = require('../lib/companyTransactions');
const { stripePayments, stripePayoutLines, stripePayouts, paymentTotals } = require('../lib/stripeLedger');
const { syncStripeSafe, lastStatus } = require('../lib/stripeSync');

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function period(q) {
  const now = new Date();
  const ym = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const from = DATE_RE.test(q.from || '') ? q.from : `${ym}-01`;
  const to = DATE_RE.test(q.to || '') ? q.to : `${ym}-31`;
  return from <= to ? { from, to } : null;
}

function fmtDate(d) {
  if (!d) return '';
  const [y, m, day] = String(d).slice(0, 10).split('-');
  return day ? `${day}.${m}.${y}` : String(d);
}
// Число за Excel на български: запетая за десетичен знак, без разделител за хиляди.
function num(n) {
  if (n === null || n === undefined || n === '') return '';
  return Number(n).toFixed(2).replace('.', ',');
}
function csvLine(values) {
  return values.map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',');
}
function sendCsv(res, name, header, rows) {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
  res.send('﻿' + [csvLine(header), ...rows.map(csvLine)].join('\n'));
}

function propertyNames(db) {
  const map = {};
  for (const p of db.prepare('SELECT id, адрес FROM properties').all()) map[p.id] = p.адрес;
  return map;
}

function bankRows(db, from, to) {
  const { rows, source, ibans } = companyTransactions(db, from, to);
  const props = propertyNames(db);
  return {
    source, accounts: ibans,
    rows: rows.map(t => ({
      id: t.id, date: t.дата, counterparty: t.контрагент || '', reason: t.основание || '',
      amount: Number(t.сума) || 0, direction: t.operation === 'Кт' ? 'in' : t.operation === 'Дт' ? 'out' : '',
      currency: t.currency || '', category: t.категория || '',
      property: t.property_id ? (props[t.property_id] || `#${t.property_id}`) : '',
      account: t.account_iban || '',
    })),
  };
}

// Сумите по валута — приходи и разходи отделно (валутите не се смесват).
function bankTotals(rows) {
  const out = {};
  for (const r of rows) {
    const c = r.currency || '—';
    out[c] = out[c] || { in: 0, out: 0 };
    if (r.direction === 'in') out[c].in += r.amount;
    else if (r.direction === 'out') out[c].out += r.amount;
  }
  for (const c of Object.keys(out)) {
    out[c].in = Math.round(out[c].in * 100) / 100;
    out[c].out = Math.round(out[c].out * 100) / 100;
  }
  return out;
}

const BANK_HEADER = ['Дата', 'Посока', 'Сума', 'Валута', 'Контрагент', 'Основание', 'Категория', 'Имот', 'Сметка'];
function bankCsvRow(r) {
  return [fmtDate(r.date), r.direction === 'in' ? 'Приход (Кт)' : r.direction === 'out' ? 'Разход (Дт)' : '',
    num(r.amount), r.currency, r.counterparty, r.reason, r.category, r.property, r.account];
}

// Фирмените разходни фактури за периода — по дата на фактурата, а без нея по
// счетоводния месец. Неразчетените (качен файл без сума, в обработка, с грешка)
// не са фактури още.
function expenseRows(db, from, to) {
  const props = propertyNames(db);
  const rows = db.prepare(`
    SELECT id, invoice_date, invoice_number, supplier_name, supplier_eik, amount_no_vat, vat_amount,
           amount, currency, expense_category, месец, property_id, paid, paid_date, payment_type, reason
      FROM expense_invoices
     WHERE (scope IS NULL OR scope = 'business')
       AND COALESCE(status, '') NOT IN ('processing', 'error')
       AND NOT (COALESCE(status, '') = 'pending' AND amount IS NULL)
       AND COALESCE(invoice_date, месец || '-01') >= ? AND COALESCE(invoice_date, месец || '-01') <= ?
     ORDER BY COALESCE(invoice_date, месец || '-01'), id`).all(from, to);
  return rows.map(e => ({
    id: e.id, date: e.invoice_date || '', number: e.invoice_number || '', supplier: e.supplier_name || '',
    eik: e.supplier_eik || '', net: e.amount_no_vat, vat: e.vat_amount, total: Number(e.amount) || 0,
    currency: e.currency || '', category: e.expense_category || '', month: e.месец || '',
    property: e.property_id ? (props[e.property_id] || `#${e.property_id}`) : '',
    paid: !!e.paid, paid_date: e.paid_date || '', payment_type: e.payment_type || '', reason: e.reason || '',
  }));
}

const EXPENSE_HEADER = ['Дата на фактурата', 'Номер', 'Доставчик', 'ЕИК', 'Без ДДС', 'ДДС', 'Общо', 'Валута',
  'Категория', 'Счетоводен месец', 'Имот', 'Платена', 'Дата на плащане', 'Плащане', 'Основание'];
function expenseCsvRow(e) {
  return [fmtDate(e.date), e.number, e.supplier, e.eik, num(e.net), num(e.vat), num(e.total), e.currency,
    e.category, e.month, e.property, e.paid ? 'да' : 'не', fmtDate(e.paid_date), e.payment_type, e.reason];
}

const STRIPE_HEADER = ['Дата', 'Вид', 'Бруто', 'Такса', 'Нето', 'Валута', 'Фактура №', 'Получател', 'Имот',
  'Имейл', 'Превод', 'Дата на превода', 'Описание', 'Stripe ID'];
function stripeCsvRow(r) {
  return [fmtDate(r.date), r.what, num(r.gross), num(r.fee), num(r.net), r.currency, r.invoice_number, r.recipient,
    r.property, r.email, r.payout_id, fmtDate(r.payout_arrival), r.description, r.id];
}
const PAYOUT_HEADER = ['Превод', 'Дата на превода', 'Сума на превода', 'Валута', 'Дата на плащането', 'Вид', 'Бруто',
  'Такса', 'Нето', 'Фактура №', 'Получател', 'Имот', 'Имейл', 'Описание', 'Stripe ID'];
function payoutCsvRow(r) {
  return [r.payout_id, fmtDate(r.payout_arrival), num(r.payout_amount), r.currency, fmtDate(r.date), r.what,
    num(r.gross), num(r.fee), num(r.net), r.invoice_number, r.recipient, r.property, r.email, r.description, r.id];
}

// Stripe е само на централния акаунт (org 1). getStripe се подава в тестовете.
module.exports = function (db, { getStripe } = {}) {
  const router = express.Router();
  const stripeClient = () => (getStripe ? getStripe() : require('./payments').getStripe());
  const isPlatformOrg = (req) => Number(req.user?.organization_id ?? db.orgId) === 1;

  router.use((req, res, next) => {
    const role = req.user?.role;
    if (role !== 'admin' && role !== 'accountant') return res.status(403).json({ error: 'Forbidden' });
    next();
  });

  const withPeriod = (fn) => (req, res) => {
    const p = period(req.query);
    if (!p) return res.status(400).json({ error: 'Невалиден период' });
    try { fn(req, res, p); } catch (err) { res.status(500).json({ error: err.message }); }
  };

  router.get('/bank', withPeriod((req, res, { from, to }) => {
    const b = bankRows(db, from, to);
    res.json({ from, to, ...b, totals: bankTotals(b.rows) });
  }));
  router.get('/bank.csv', withPeriod((req, res, { from, to }) => {
    sendCsv(res, `bank_${from}_${to}.csv`, BANK_HEADER, bankRows(db, from, to).rows.map(bankCsvRow));
  }));
  router.get('/expenses', withPeriod((req, res, { from, to }) => {
    res.json({ from, to, rows: expenseRows(db, from, to) });
  }));
  router.get('/expenses.csv', withPeriod((req, res, { from, to }) => {
    sendCsv(res, `expenses_${from}_${to}.csv`, EXPENSE_HEADER, expenseRows(db, from, to).map(expenseCsvRow));
  }));

  // ─── Stripe ────────────────────────────────────────────────────────────────
  router.get('/stripe', withPeriod((req, res, { from, to }) => {
    if (!isPlatformOrg(req)) return res.json({ from, to, available: false, payments: [], payouts: [], totals: {} });
    const payments = stripePayments(db, from, to);
    res.json({
      from, to, available: true, configured: !!stripeClient(), status: lastStatus(db),
      payments, totals: paymentTotals(payments), payouts: stripePayouts(db, from, to),
    });
  }));
  router.get('/stripe.csv', withPeriod((req, res, { from, to }) => {
    const rows = isPlatformOrg(req) ? stripePayments(db, from, to) : [];
    sendCsv(res, `stripe_${from}_${to}.csv`, STRIPE_HEADER, rows.map(stripeCsvRow));
  }));
  router.get('/stripe-payouts.csv', withPeriod((req, res, { from, to }) => {
    const rows = isPlatformOrg(req) ? stripePayoutLines(db, from, to) : [];
    sendCsv(res, `stripe_payouts_${from}_${to}.csv`, PAYOUT_HEADER, rows.map(payoutCsvRow));
  }));
  // Обновяване от Stripe — чете оттам и пише само в локалното огледало.
  let syncing = null;
  router.post('/stripe/sync', async (req, res) => {
    if (!isPlatformOrg(req)) return res.status(400).json({ error: 'Stripe е само за централния акаунт' });
    const stripe = stripeClient();
    if (!stripe) return res.status(503).json({ error: 'Stripe не е настроен на сървъра' });
    try {
      syncing = syncing || syncStripeSafe(db, stripe).finally(() => { syncing = null; });
      const r = await syncing;
      res.status(r.ok ? 200 : 502).json(r);
    } catch (err) { res.status(500).json({ error: err.message }); }
  });

  return router;
};

module.exports._test = { period, num, fmtDate, csvLine, bankRows, bankTotals, bankCsvRow, expenseRows, expenseCsvRow, stripeCsvRow, payoutCsvRow };
