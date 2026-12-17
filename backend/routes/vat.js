// ДДС — подадените в НАП справки-декларации и дневници, сверени със Skyrent.
//
//   GET    /api/vat/overview?year=2026   по месеци: декларацията, сверката, плащането
//   GET    /api/vat/period/:p            един месец подробно (p = 202610 или 2026-10)
//   POST   /api/vat/upload               файловете от портала на НАП (TXT или ZIP, няколко месеца наведнъж)
//   DELETE /api/vat/period/:p            махни качените файлове за месеца (само админ)
//
// Файловете се свалят от portal.nra.bg → „Справка-декларация по ЗДДС" →
// „Подадени данни" (DEKLAR.TXT, PRODAGBI.TXT, POKUPKI.TXT, VIES.TXT). Публичното
// API на НАП не дава ДДС — проверено 13.12.2026.
const express = require('express');
const multer = require('multer');
const { readBundles, VatFileError } = require('../lib/vatFiles');
const store = require('../lib/vatStore');
const R = require('../lib/vatReconcile');
const { vatRows, vatSummary } = require('../lib/vatSummary');
const { companyTransactions, readJsonSetting } = require('../lib/companyTransactions');

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024, files: 60 } });

const parsePeriod = (p) => {
  const s = String(p || '').replace('-', '');
  return /^\d{6}$/.test(s) && Number(s.slice(4)) >= 1 && Number(s.slice(4)) <= 12 ? s : null;
};

// Името от multer идва като latin1.
const fileName = (n) => { try { return Buffer.from(n, 'latin1').toString('utf8'); } catch (_) { return n; } };

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

module.exports = function (db, { orgContext } = {}) {
  const router = express.Router();
  const ctx = orgContext || require('../db/db').orgContext;

  router.use((req, res, next) => {
    const role = req.user?.role;
    if (role !== 'admin' && role !== 'accountant') return res.status(403).json({ error: 'Forbidden' });
    next();
  });

  const issuerVat = () => (readJsonSetting(db, 'issuer') || {}).vat_number || '';

  // Кеш за една заявка: прочетените периоди и номерата в дневниците им.
  function session() {
    const loaded = new Map();
    const load = (p) => { if (!loaded.has(p)) loaded.set(p, store.loadPeriod(db, p)); return loaded.get(p); };
    let all = null;
    const allPeriods = () => (all = all || store.storedPeriods(db));
    const numbers = (p, key) => {
      const res = load(p);
      const rows = (res && res[key]) || [];
      return new Set(rows.map(r => R.numKey(key === 'sales' ? r['02-05'] : r['03-06'])));
    };
    const others = (p, key) => {
      const out = {};
      for (const q of allPeriods()) if (q !== p) out[q] = numbers(q, key);
      return out;
    };
    let invMap = null;
    const elsewhere = () => {
      if (invMap) return invMap;
      invMap = new Map();
      const rows = db.prepare(`SELECT i.id, i.invoice_number, i.type, i.amount, i.vat_amount, i.recipient_name, i.tenant_name,
          COALESCE(NULLIF(i.tax_event_date,''), i.issued_at) AS doc_date, p.адрес AS property_address
        FROM rent_invoices i LEFT JOIN properties p ON p.id = i.property_id
        WHERE i.issuer_owner_id IS NULL`).all(); // документите на собственици са в техните дневници
      for (const r of rows) { const k = R.numKey(r.invoice_number); if (k) invMap.set(k, r); }
      return invMap;
    };
    return { load, others, elsewhere };
  }

  function expensesAround(period) {
    const ym = R.ymOf(period);
    const from = R.addDays(`${ym}-01`, -400);
    const to = R.addDays(R.monthEnd(ym), 31);
    return db.prepare(`
      SELECT id, invoice_number, invoice_date, supplier_name, supplier_eik, amount_no_vat, vat_amount, amount, currency, bank_tx_id
        FROM expense_invoices
       WHERE (scope IS NULL OR scope = 'business')
         AND COALESCE(status, '') NOT IN ('processing', 'error')
         AND NOT (COALESCE(status, '') = 'pending' AND amount IS NULL)
         AND COALESCE(invoice_date, месец || '-01') >= ? AND COALESCE(invoice_date, месец || '-01') <= ?`).all(from, to);
  }

  function bankAround(period, purch) {
    const ym = R.ymOf(period);
    const dates = (purch || []).map(r => R.isoDate(r['03-07'])).filter(Boolean).sort();
    const start = dates[0] && dates[0] < `${ym}-01` ? dates[0] : `${ym}-01`;
    const end = dates.length && dates[dates.length - 1] > R.monthEnd(ym) ? dates[dates.length - 1] : R.monthEnd(ym);
    return companyTransactions(db, R.addDays(start, -10), R.addDays(end, 60)).rows.filter(t => t.operation === 'Дт');
  }

  function skyrentSales(ym) {
    const s = vatSummary(db, ym);
    return {
      count: s.invoices.count + s.credit_notes.count,
      base: r2(s.invoices.base - s.credit_notes.base), vat: s.vat_due,
    };
  }

  function report(period, S) {
    const ym = R.ymOf(period);
    const res = S.load(period);
    const out = { period, ym, currency: R.periodCurrency(period), skyrent: skyrentSales(ym) };
    if (!res) return { ...out, uploaded: false };
    out.uploaded = true;
    out.meta = res.meta;
    if (res.error) return { ...out, error: res.error };
    out.vat_id = res.vat_id;
    out.decl = R.declSummary(period, res.decl);
    if (res.sales) {
      out.sales = R.reconcileSales({
        ledger: res.sales, invoices: vatRows(db, ym), elsewhere: S.elsewhere(), otherLedgers: S.others(period, 'sales'),
      });
    }
    const bank = (res.purch || res.decl) ? bankAround(period, res.purch) : [];
    if (res.purch) {
      out.purch = R.reconcilePurchases({
        period, ledger: res.purch, expenses: expensesAround(period), bank, otherLedgers: S.others(period, 'purch'),
      });
    }
    out.payment = R.vatPayment({ period, decl: res.decl, bank });
    if (res.vies) out.vies = { rows: res.vies.rows.length, total: r2(res.vies.total) };
    return out;
  }

  router.get('/overview', (req, res) => {
    try {
      const now = new Date();
      const year = /^\d{4}$/.test(req.query.year || '') ? req.query.year : String(now.getFullYear());
      const S = session();
      const set = new Set(store.storedPeriods(db, year));
      const lastMonth = year < String(now.getFullYear()) ? 12 : year > String(now.getFullYear()) ? 0 : now.getMonth() + 1;
      for (let m = 1; m <= lastMonth; m++) set.add(`${year}${String(m).padStart(2, '0')}`);
      const months = [...set].sort().map(p => {
        const r = report(p, S);
        // В прегледа — без редовете, само броевете.
        return {
          period: r.period, ym: r.ym, currency: r.currency, uploaded: r.uploaded, error: r.error,
          files: r.meta ? r.meta.files : [], uploaded_at: r.meta ? r.meta.uploaded_at : null,
          decl: r.decl || null, skyrent: r.skyrent,
          sales: r.sales ? r.sales.counts : null, purch: r.purch ? r.purch.counts : null,
          payment: r.payment || null,
        };
      });
      const years = [...new Set([...store.storedPeriods(db).map(p => p.slice(0, 4)), String(now.getFullYear())])].sort();
      res.json({ year, years, issuer_vat: issuerVat(), months });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.get('/period/:p', (req, res) => {
    const period = parsePeriod(req.params.p);
    if (!period) return res.status(400).json({ error: 'Невалиден период' });
    try {
      res.json({ issuer_vat: issuerVat(), ...report(period, session()) });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.post('/upload', upload.array('files', 60), ctx, (req, res) => {
    const files = (req.files || []).map(f => ({ name: fileName(f.originalname), buf: f.buffer }));
    if (!files.length) return res.status(400).json({ error: 'Няма качени файлове' });
    let parsed;
    try {
      parsed = readBundles(files);
    } catch (err) {
      if (err instanceof VatFileError) return res.status(400).json({ error: err.message });
      return res.status(500).json({ error: err.message });
    }
    const { unknown, orphans } = parsed;
    if (!Object.keys(parsed.bundles).length) {
      return res.status(400).json({ error: 'Няма файлове от НАП (DEKLAR.TXT, PRODAGBI.TXT, POKUPKI.TXT, VIES.TXT) с данъчен период в тях', unknown, orphans });
    }
    try {
      const results = store.savePeriods(db, parsed, { expectVat: issuerVat(), user: req.user?.username || req.user?.email || String(req.user?.id || '') });
      res.json({ results, unknown, orphans });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.delete('/period/:p', (req, res) => {
    if (req.user?.role !== 'admin') return res.status(403).json({ error: 'Само админ може да маха качени файлове' });
    const period = parsePeriod(req.params.p);
    if (!period) return res.status(400).json({ error: 'Невалиден период' });
    res.json({ deleted: store.deletePeriod(db, period) });
  });

  return router;
};
