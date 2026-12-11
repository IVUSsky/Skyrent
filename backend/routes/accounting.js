// Счетоводен раздел — преглед и експорт за счетоводителя (и за админа).
//
//   GET /api/accounting/bank?from=&to=          движенията по ФИРМЕНИТЕ сметки
//   GET /api/accounting/bank.csv?from=&to=
//   GET /api/accounting/expenses?from=&to=      фирмените разходни фактури
//   GET /api/accounting/expenses.csv?from=&to=
//
// Само четене. Личните сметки и личните разходи никога не влизат (виж
// lib/companyTransactions.js). Периодът е по дата (YYYY-MM-DD), включително
// двата края; без период — текущият месец.
const express = require('express');
const { companyTransactions } = require('../lib/companyTransactions');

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

module.exports = function (db) {
  const router = express.Router();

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

  return router;
};

module.exports._test = { period, num, fmtDate, csvLine, bankRows, bankTotals, bankCsvRow, expenseRows, expenseCsvRow };
