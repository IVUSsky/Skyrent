// /api/personal — личен бюджет: доходи (заплата, договор управление, дивиденти,
// лихва от Болгар капитал, друго) + месечно резюме (доход − лични разходи).
//
// Източници:
//   1. ProBanking импорт auto-създава personal_income при scope='personal' Кт.
//   2. Ръчно — за заплати от друга банка / cash.
//   3. От съществуваща банкова tx — endpoint POST /income/from-tx/:tx_id.

const express = require('express');
const { personalSummary, personalTimeline } = require('../lib/personalSummary');
const { loanBalanceNow } = require('../lib/loanBalance');
const { computeAccountBalances } = require('../lib/accountBalances');
const { computeWealth } = require('../lib/wealthSnapshot');
const { savingsSummary, loadExclude, saveExclude } = require('../lib/savingsSummary');

const INCOME_TYPES = ['заплата', 'управление', 'дивидент', 'лихва_болгар', 'sky_capital', 'друго'];

module.exports = function(db) {
  const router = express.Router();

  // Tenants не виждат личния модул
  router.use((req, res, next) => {
    if (req.user?.role === 'tenant') return res.status(403).json({ error: 'Само за администратори' });
    next();
  });

  // ── Income CRUD ──────────────────────────────────────────────────────────
  router.get('/income', (req, res) => {
    const { month, тип } = req.query;
    let sql = `SELECT pi.*, t.контрагент AS tx_контрагент, t.основание AS tx_основание
               FROM personal_income pi
               LEFT JOIN transactions t ON t.id = pi.bank_tx_id
               WHERE 1=1`;
    const p = [];
    if (month) { sql += " AND strftime('%Y-%m', pi.дата) = ?"; p.push(month); }
    if (тип)   { sql += ' AND pi.тип = ?';                     p.push(тип); }
    sql += ' ORDER BY pi.дата DESC, pi.id DESC';
    res.json(db.prepare(sql).all(...p));
  });

  router.post('/income', (req, res) => {
    const b = req.body || {};
    if (!b.дата || !b.тип || b.сума === undefined) {
      return res.status(400).json({ error: 'дата, тип и сума са задължителни' });
    }
    if (!INCOME_TYPES.includes(b.тип)) {
      return res.status(400).json({ error: `тип трябва да е едно от: ${INCOME_TYPES.join(', ')}` });
    }
    const r = db.prepare(`INSERT INTO personal_income (дата, тип, сума, валута, източник, бележка, bank_tx_id)
                          VALUES (?,?,?,?,?,?,?)`).run(
      b.дата, b.тип, Number(b.сума),
      b.валута || (b.дата >= '2026-01-01' ? 'EUR' : 'BGN'),
      b.източник || '',
      b.бележка || '',
      b.bank_tx_id || null
    );
    res.status(201).json({ id: r.lastInsertRowid });
  });

  router.put('/income/:id', (req, res) => {
    const existing = db.prepare('SELECT * FROM personal_income WHERE id=?').get(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Not found' });
    const b = req.body || {};
    if (b.тип && !INCOME_TYPES.includes(b.тип)) {
      return res.status(400).json({ error: `тип: ${INCOME_TYPES.join(', ')}` });
    }
    db.prepare(`UPDATE personal_income
                SET дата=?, тип=?, сума=?, валута=?, източник=?, бележка=?
                WHERE id=?`).run(
      b.дата ?? existing.дата,
      b.тип  ?? existing.тип,
      b.сума !== undefined ? Number(b.сума) : existing.сума,
      b.валута ?? existing.валута,
      b.източник ?? existing.източник,
      b.бележка ?? existing.бележка,
      req.params.id
    );
    res.json({ ok: true });
  });

  router.delete('/income/:id', (req, res) => {
    db.prepare('DELETE FROM personal_income WHERE id=?').run(req.params.id);
    res.json({ ok: true });
  });

  // POST /income/from-tx/:tx_id  Body: { тип, бележка? }
  // Маркира съществуваща банкова Кт транзакция като личен доход:
  //  - сменя transactions.scope='personal' + категория съответна
  //  - създава personal_income запис ако не съществува
  router.post('/income/from-tx/:tx_id', (req, res) => {
    const tx = db.prepare('SELECT * FROM transactions WHERE id=?').get(req.params.tx_id);
    if (!tx) return res.status(404).json({ error: 'Транзакцията не е намерена' });
    if (tx.operation !== 'Кт') return res.status(400).json({ error: 'Само Кт транзакции могат да бъдат маркирани като доход' });
    const b = req.body || {};
    const тип = b.тип || 'друго';
    if (!INCOME_TYPES.includes(тип)) {
      return res.status(400).json({ error: `тип: ${INCOME_TYPES.join(', ')}` });
    }
    const already = db.prepare('SELECT id FROM personal_income WHERE bank_tx_id=?').get(tx.id);
    const doIt = db.transaction(() => {
      db.prepare("UPDATE transactions SET scope='personal', категория=? WHERE id=?")
        .run(тип, tx.id);
      if (already) {
        db.prepare('UPDATE personal_income SET тип=?, бележка=? WHERE id=?')
          .run(тип, b.бележка || `Маркирана от bank tx #${tx.id}`, already.id);
        return already.id;
      }
      const r = db.prepare(`INSERT INTO personal_income
        (дата, тип, сума, валута, източник, бележка, bank_tx_id)
        VALUES (?,?,?,?,?,?,?)`).run(
        tx.дата, тип, tx.сума,
        tx.currency || (tx.дата >= '2026-01-01' ? 'EUR' : 'BGN'),
        tx.контрагент || '',
        b.бележка || tx.основание || '',
        tx.id
      );
      return r.lastInsertRowid;
    });
    const id = doIt();
    res.status(201).json({ id, marked_tx: tx.id });
  });

  // POST /tx/:tx_id/scope  Body: { scope: 'personal' | 'business' }
  // Просто превключва scope без да създава personal_income (за разходи / други).
  router.post('/tx/:tx_id/scope', (req, res) => {
    const scope = (req.body?.scope || '').toLowerCase();
    if (!['personal', 'business'].includes(scope)) {
      return res.status(400).json({ error: "scope: 'personal' | 'business'" });
    }
    const tx = db.prepare('SELECT id FROM transactions WHERE id=?').get(req.params.tx_id);
    if (!tx) return res.status(404).json({ error: 'Not found' });
    db.prepare('UPDATE transactions SET scope=? WHERE id=?').run(scope, tx.id);
    // Ако има свързана expense_invoices, я обнови също
    db.prepare('UPDATE expense_invoices SET scope=? WHERE bank_tx_id=?').run(scope, tx.id);
    res.json({ ok: true, scope });
  });

  // ── Helper: parse period query (?month=YYYY-MM | ?from=YYYY-MM-DD&to=... | ?months=N)
  // Връща { from, to, label } като ISO дати.
  // Поправено: ползва локални дати (не UTC) за да избегне TZ off-by-one.
  // "Nм" = последните N месеца включително днес (today.setMonth(today.getMonth() - N)).
  function localDate(d) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }
  function parsePeriod(q) {
    if (q.month && /^\d{4}-\d{2}$/.test(q.month)) {
      const [y, m] = q.month.split('-');
      const last = localDate(new Date(Number(y), Number(m), 0));
      return { from: `${q.month}-01`, to: last, label: q.month };
    }
    if (q.from && q.to) {
      return { from: q.from, to: q.to, label: `${q.from}…${q.to}` };
    }
    if (q.months) {
      const n = Math.min(60, Math.max(1, Number(q.months) || 1));
      const today = new Date();
      const from = new Date(today);
      from.setMonth(from.getMonth() - n);
      return { from: localDate(from), to: localDate(today), label: `последни ${n} мес` };
    }
    // default: current month
    const today = new Date();
    const t = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}`;
    const last = localDate(new Date(today.getFullYear(), today.getMonth() + 1, 0));
    return { from: `${t}-01`, to: last, label: t };
  }

  // ── Period summary ────────────────────────────────────────────────────────
  // Доходи (по тип), лични разходи (по категория), капитал, неутрални потоци —
  // ВСИЧКО В ЕВРО. Сметачът е в lib/personalSummary.js (общ с графиката).
  // Параметри: ?month=YYYY-MM ИЛИ ?from=YYYY-MM-DD&to=YYYY-MM-DD ИЛИ ?months=N
  router.get('/summary', (req, res) => {
    res.json(personalSummary(db, parsePeriod(req.query)));
  });

  // PATCH /loans/:id/external — маркира кредит като плащан externally (от друг)
  router.patch('/loans/:id/external', (req, res) => {
    const { paid_external, paid_external_note } = req.body || {};
    db.prepare('UPDATE loans SET paid_external = ?, paid_external_note = ? WHERE id = ?')
      .run(paid_external ? 1 : 0, paid_external_note || null, req.params.id);
    res.json({ ok: true });
  });

  // ── Loans summary (ипотеки + плащания) ──────────────────────────────────
  // Match-ва loans.договор с tx.основание (търси "договор" pattern в основание).
  // За всеки loan: сума платена досега, # вноски, очаквана следваща дата/сума.
  router.get('/loans/summary', (req, res) => {
    const loans = db.prepare('SELECT * FROM loans').all();
    if (!loans.length) return res.json({ loans: [], общо_дълг: 0, общо_платено: 0 });

    const result = [];
    for (const loan of loans) {
      // External-paid loans: skip bank tx-те matching, no payments expected here
      if (loan.paid_external) {
        result.push({ ...loan, остатък_днес: loanBalanceNow(loan), платено: 0, брой_вноски: 0, последна_дата: null, search_key: null });
        continue;
      }
      const dog = (loan.договор || '').trim();
      if (!dog) {
        result.push({ ...loan, остатък_днес: loanBalanceNow(loan), платено: 0, брой_вноски: 0, последна_дата: null });
        continue;
      }
      // Извлечи числов част от договора (напр. "902-1212686" → "1212686")
      const numMatch = dog.match(/(\d{5,})/);
      const searchKey = numMatch ? numMatch[1] : dog;

      const payments = db.prepare(`
        SELECT id, дата, сума, основание FROM transactions
        WHERE operation = 'Дт'
          AND категория = 'вноска'
          AND основание LIKE ?
        ORDER BY дата ASC
      `).all(`%${searchKey}%`);

      const платено = payments.reduce((s, p) => s + Number(p.сума || 0), 0);
      const последна = payments[payments.length - 1];
      const първа = payments[0];

      result.push({
        ...loan,
        остатък_днес: loanBalanceNow(loan),
        платено: Number(платено.toFixed(2)),
        брой_вноски: payments.length,
        първа_вноска: първа?.дата || null,
        последна_вноска: последна?.дата || null,
        последна_сума: последна ? Number((Number(последна.сума) || 0).toFixed(2)) : null,
        search_key: searchKey,
      });
    }

    res.json({
      loans: result,
      // остатъкът ДНЕС по погасителния план (въведеният е снимка към balance_date)
      общо_дълг:     Number(loans.reduce((s, l) => s + (Number(loanBalanceNow(l)) || 0), 0).toFixed(2)),
      общо_месечна:  Number(loans.reduce((s, l) => s + (Number(l.вноска) || 0), 0).toFixed(2)),
      общо_платено:  Number(result.reduce((s, l) => s + l.платено, 0).toFixed(2)),
      общо_вноски:   result.reduce((s, l) => s + l.брой_вноски, 0),
    });
  });

  // ── Категоризация по контрагент (batch) ─────────────────────────────────
  // GET /categorize/contractors?category=X&op=Дт
  // Връща групи контрагенти със същата текуща категория, сортирани по сума.
  router.get('/categorize/contractors', (req, res) => {
    const cat = req.query.category;
    const op = req.query.op || 'Дт';
    const scope = req.query.scope || 'personal';
    if (!cat) return res.status(400).json({ error: 'category е задължителна' });

    // Use JS-side grouping за case-insensitive cyrillic match
    const rows = db.prepare(`
      SELECT id, дата, контрагент, основание, сума, operation, scope, категория
      FROM transactions
      WHERE категория = ? AND operation = ? AND scope = ?
        AND контрагент IS NOT NULL AND контрагент != ''
    `).all(cat, op, scope);

    const groups = new Map();
    for (const r of rows) {
      const key = r.контрагент.trim();
      if (!groups.has(key)) groups.set(key, { контрагент: key, count: 0, total: 0, sample: r.основание, ids: [] });
      const g = groups.get(key);
      g.count++;
      g.total += Number(r.сума) || 0;
      if (g.ids.length < 100) g.ids.push(r.id);
    }
    const list = [...groups.values()].sort((a, b) => b.total - a.total);
    res.json({
      brой_контрагенти: list.length,
      общо_сума: Number(list.reduce((s, g) => s + g.total, 0).toFixed(2)),
      контрагенти: list.map(g => ({ ...g, total: Number(g.total.toFixed(2)) })),
    });
  });

  // POST /categorize/contractor { contractor, category, scope?, save_rule? }
  // Batch update на всички tx-те от този контрагент + (optional) tx_rule.
  // Auto-rebuild на personal_income за income категории (заплата, упрedение,
  // sky_capital, лихва_болгар, наем на personal scope).
  const PERSONAL_INCOME_CATS_SET = new Set(['заплата','управление','sky_capital','лихва_болгар','наем']);

  router.post('/categorize/contractor', (req, res) => {
    const { contractor, category, scope } = req.body || {};
    if (!contractor || !category) return res.status(400).json({ error: 'contractor + category са задължителни' });

    const candidates = db.prepare(`SELECT id, контрагент FROM transactions WHERE контрагент IS NOT NULL`).all();
    const target = contractor.toLowerCase();
    const matchIds = candidates.filter(t => (t.контрагент || '').toLowerCase().includes(target)).map(t => t.id);

    let updated = 0;
    let pincomeCreated = 0;
    const upd = scope
      ? db.prepare('UPDATE transactions SET категория = ?, scope = ? WHERE id = ?')
      : db.prepare('UPDATE transactions SET категория = ? WHERE id = ?');
    const updExp = db.prepare('UPDATE expense_invoices SET expense_category = ?, scope = COALESCE(?, scope) WHERE bank_tx_id = ?');
    const getTx = db.prepare('SELECT * FROM transactions WHERE id = ?');
    const hasPi = db.prepare('SELECT id FROM personal_income WHERE bank_tx_id = ?');
    const insertPi = db.prepare(`INSERT INTO personal_income
      (дата, тип, сума, валута, източник, бележка, bank_tx_id) VALUES (?,?,?,?,?,?,?)`);

    const doIt = db.transaction(() => {
      for (const id of matchIds) {
        if (scope) upd.run(category, scope, id);
        else       upd.run(category, id);
        updExp.run(category, scope || null, id);
        updated++;
        // Auto-rebuild personal_income за income категории при personal scope
        if (PERSONAL_INCOME_CATS_SET.has(category)) {
          const tx = getTx.get(id);
          if (tx && tx.operation === 'Кт' && tx.scope === 'personal' && !hasPi.get(id)) {
            let pincomeType = 'друго';
            if (category === 'заплата')       pincomeType = 'заплата';
            else if (category === 'управление') pincomeType = 'управление';
            else if (category === 'sky_capital') pincomeType = 'sky_capital';
            else if (category === 'лихва_болгар') pincomeType = 'лихва_болгар';
            // наем → 'друго' (личен)
            insertPi.run(tx.дата, pincomeType, tx.сума, tx.currency || 'EUR',
                         tx.контрагент || '', tx.основание || '', tx.id);
            pincomeCreated++;
          }
        }
      }
      // tx_rule upsert
      const existing = db.prepare('SELECT id FROM tx_rules WHERE LOWER(pattern) = LOWER(?)').get(contractor);
      if (existing) {
        db.prepare('UPDATE tx_rules SET категория = ?, scope = ? WHERE id = ?').run(category, scope || 'business', existing.id);
      } else {
        db.prepare('INSERT INTO tx_rules (pattern, категория, scope) VALUES (?, ?, ?)').run(contractor, category, scope || 'business');
      }
    });
    doIt();

    res.json({ updated, contractor, category, scope: scope || 'unchanged', rule_saved: true, personal_income_created: pincomeCreated });
  });

  // GET /search/tx?q=keyword — намира tx-те съдържащи keyword в контрагент
  // или основание. Полезно за намиране на Bulgar дивиденти, който може да
  // не са в обичайните места.
  router.get('/search/tx', (req, res) => {
    const q = (req.query.q || '').toLowerCase().trim();
    if (!q) return res.status(400).json({ error: 'q е задължително' });
    const all = db.prepare(`SELECT id, дата, контрагент, основание, сума, operation, категория, scope
                            FROM transactions ORDER BY дата DESC LIMIT 5000`).all();
    const matches = all.filter(t =>
      (t.контрагент || '').toLowerCase().includes(q) ||
      (t.основание  || '').toLowerCase().includes(q)
    );
    res.json({ q, count: matches.length, tx: matches.slice(0, 100) });
  });

  // ── Movements per direction (за clickable KPI cards) ────────────────────
  // GET /movements?direction=in|out&month= | from=&to= | months=
  // direction=in:  Кт от personal сметка + personal_income
  // direction=out: Дт от personal сметка
  router.get('/movements', (req, res) => {
    const { from, to, label } = parsePeriod(req.query);
    const direction = (req.query.direction || 'out').toLowerCase();
    const op = direction === 'in' ? 'Кт' : 'Дт';

    const rows = db.prepare(`
      SELECT t.id, t.дата, t.контрагент, t.основание, t.сума, t.operation,
             t.категория, t.scope, t.currency
      FROM transactions t
      WHERE t.scope = 'personal'
        AND t.operation = ?
        AND t.дата BETWEEN ? AND ?
      ORDER BY t.дата DESC, t.сума DESC
    `).all(op, from, to);

    // Group by категория за визуални секции
    const byCategory = {};
    let total = 0;
    for (const r of rows) {
      const key = r.категория || 'друго';
      if (!byCategory[key]) byCategory[key] = { категория: key, total: 0, count: 0, items: [] };
      byCategory[key].total += Number(r.сума) || 0;
      byCategory[key].count++;
      byCategory[key].items.push(r);
      total += Number(r.сума) || 0;
    }
    const groups = Object.values(byCategory).sort((a, b) => b.total - a.total);

    res.json({
      период: { from, to, label },
      direction,
      общо: Number(total.toFixed(2)),
      брой: rows.length,
      групи: groups,
      tx: rows,
    });
  });

  // ── Детайлен анализ на разходи за период ────────────────────────────────
  // GET /expenses/breakdown?month= | ?from=&to= | ?months=
  // Връща: топ контрагенти, top 30 разходи, дневен/месечен trend, breakdown по категория.
  router.get('/expenses/breakdown', (req, res) => {
    const { from, to, label } = parsePeriod(req.query);

    const byCategory = db.prepare(`
      SELECT expense_category, currency,
             SUM(amount) AS total, COUNT(*) AS count,
             AVG(amount) AS средно, MAX(amount) AS макс, MIN(amount) AS мин
      FROM expense_invoices
      WHERE scope='personal'
        AND (invoice_date BETWEEN ? AND ?
             OR (invoice_date IS NULL AND месец BETWEEN ? AND ?))
      GROUP BY expense_category, currency
      ORDER BY total DESC
    `).all(from, to, from.slice(0, 7), to.slice(0, 7));

    const byContractor = db.prepare(`
      SELECT supplier_name, currency,
             SUM(amount) AS total, COUNT(*) AS count
      FROM expense_invoices
      WHERE scope='personal'
        AND (invoice_date BETWEEN ? AND ?
             OR (invoice_date IS NULL AND месец BETWEEN ? AND ?))
        AND supplier_name IS NOT NULL AND supplier_name != ''
      GROUP BY supplier_name, currency
      ORDER BY total DESC
      LIMIT 30
    `).all(from, to, from.slice(0, 7), to.slice(0, 7));

    const byMonth = db.prepare(`
      SELECT
        COALESCE(strftime('%Y-%m', invoice_date), месец) AS месец,
        expense_category,
        SUM(amount) AS total
      FROM expense_invoices
      WHERE scope='personal'
        AND (invoice_date BETWEEN ? AND ?
             OR (invoice_date IS NULL AND месец BETWEEN ? AND ?))
      GROUP BY месец, expense_category
      ORDER BY месец ASC
    `).all(from, to, from.slice(0, 7), to.slice(0, 7));

    const top = db.prepare(`
      SELECT id, COALESCE(invoice_date, месец) AS дата,
             supplier_name, expense_category, amount, currency, reason
      FROM expense_invoices
      WHERE scope='personal'
        AND (invoice_date BETWEEN ? AND ?
             OR (invoice_date IS NULL AND месец BETWEEN ? AND ?))
      ORDER BY amount DESC
      LIMIT 30
    `).all(from, to, from.slice(0, 7), to.slice(0, 7));

    const total = byCategory.reduce((s, r) => s + Number(r.total || 0), 0);

    res.json({
      период: { from, to, label },
      общо: Number(total.toFixed(2)),
      по_категория:   byCategory,
      по_контрагент:  byContractor,
      по_месец:       byMonth,
      топ_30:         top,
    });
  });

  // POST /rebuild-from-tx
  // Сканира съществуващите transactions и:
  // 1. За всеки Кт с категория ∈ ['заплата','управление','наем'] и scope='personal'
  //    → ако няма personal_income запис → създава го.
  // 2. За всеки Дт с scope='personal' → ако има свързан expense_invoices с
  //    различен scope → sync-ва го на 'personal'.
  // Идемпотентно — можеш да го пускаш многократно.
  router.post('/rebuild-from-tx', (req, res) => {
    const ktRows = db.prepare(`
      SELECT t.* FROM transactions t
      WHERE t.operation = 'Кт'
        AND t.scope = 'personal'
        AND t.категория IN ('заплата', 'управление', 'наем', 'sky_capital', 'лихва_болгар')
        AND NOT EXISTS (SELECT 1 FROM personal_income pi WHERE pi.bank_tx_id = t.id)
    `).all();

    const insertPi = db.prepare(`INSERT INTO personal_income
      (дата, тип, сума, валута, източник, бележка, bank_tx_id) VALUES (?,?,?,?,?,?,?)`);

    let createdIncome = 0;
    for (const t of ktRows) {
      let pincomeType = 'друго';
      if (t.категория === 'заплата')         pincomeType = 'заплата';
      else if (t.категория === 'управление') pincomeType = 'управление';
      else if (t.категория === 'sky_capital') pincomeType = 'sky_capital';
      else if (t.категория === 'лихва_болгар') pincomeType = 'лихва_болгар';
      // наем → 'друго' (личен наем)
      insertPi.run(
        t.дата, pincomeType, t.сума,
        t.currency || 'EUR',
        t.контрагент || '',
        t.основание || `Ретро от bank tx #${t.id}`,
        t.id
      );
      createdIncome++;
    }

    // Sync expense_invoices.scope = transactions.scope ако bank_tx_id linked
    const syncExpense = db.prepare(`
      UPDATE expense_invoices
      SET scope = (SELECT scope FROM transactions WHERE id = expense_invoices.bank_tx_id)
      WHERE bank_tx_id IS NOT NULL
        AND scope != (SELECT scope FROM transactions WHERE id = expense_invoices.bank_tx_id)
    `).run();

    res.json({
      создадени_доходи:  createdIncome,
      синхронизирани_разходи: syncExpense.changes,
      Кт_намерени:       ktRows.length,
    });
  });

  // POST /recategorize-by-keywords
  // Ретро update на категория на съществуващи tx-те според keywords.
  // Полезно когато имаш импортирани приход_друг/разход_друг които всъщност
  // имат specific keyword (заплати, Trading 212, и т.н.) и са били импортирани
  // преди keyword-овата логика да е добавена.
  // Body: { rules: [{ keyword, target_category, operation?, target_scope? }, ...] }
  router.post('/recategorize-by-keywords', (req, res) => {
    const rules = (req.body && Array.isArray(req.body.rules)) ? req.body.rules : [];
    if (!rules.length) return res.status(400).json({ error: 'rules array required' });

    const results = [];
    // JS-side filter защото SQLite LOWER() не handle-ва кирилица.
    // Извличаме кандидати първо според op (ако е зададен), после filter-ваме в JS.
    for (const rule of rules) {
      const kw = (rule.keyword || '').toLowerCase().trim();
      const cat = rule.target_category;
      const op = rule.operation;
      const scope = rule.target_scope;
      if (!kw || !cat) continue;

      const filterSql = op ? `SELECT id, контрагент, основание FROM transactions WHERE operation = ?`
                           : `SELECT id, контрагент, основание FROM transactions`;
      const candidates = op ? db.prepare(filterSql).all(op) : db.prepare(filterSql).all();
      const matched = candidates.filter(t =>
        (t.контрагент || '').toLowerCase().includes(kw) ||
        (t.основание  || '').toLowerCase().includes(kw)
      );

      const upd = scope
        ? db.prepare('UPDATE transactions SET scope = ?, категория = ? WHERE id = ?')
        : db.prepare('UPDATE transactions SET категория = ? WHERE id = ?');
      let count = 0;
      for (const tx of matched) {
        if (scope) upd.run(scope, cat, tx.id);
        else       upd.run(cat, tx.id);
        count++;
      }
      results.push({ keyword: kw, target_category: cat, updated: count });
    }

    // Rebuild personal_income за новите 'заплата'/'управление'/'sky_capital'/'наем' tx-те
    const ktRows = db.prepare(`
      SELECT t.* FROM transactions t
      WHERE t.operation = 'Кт'
        AND t.scope = 'personal'
        AND t.категория IN ('заплата','управление','наем','sky_capital','лихва_болгар')
        AND NOT EXISTS (SELECT 1 FROM personal_income pi WHERE pi.bank_tx_id = t.id)
    `).all();
    const insertPi = db.prepare(`INSERT INTO personal_income
      (дата, тип, сума, валута, източник, бележка, bank_tx_id) VALUES (?,?,?,?,?,?,?)`);
    let createdIncome = 0;
    for (const t of ktRows) {
      let pincomeType = 'друго';
      if (t.категория === 'заплата')          pincomeType = 'заплата';
      else if (t.категория === 'управление')  pincomeType = 'управление';
      else if (t.категория === 'sky_capital') pincomeType = 'sky_capital';
      else if (t.категория === 'лихва_болгар') pincomeType = 'лихва_болгар';
      insertPi.run(t.дата, pincomeType, t.сума, t.currency || 'EUR',
                   t.контрагент || '', t.основание || '', t.id);
      createdIncome++;
    }

    res.json({ rules_applied: results, personal_income_created: createdIncome });
  });

  // POST /scope/by-keyword  { keyword, scope: 'personal'|'business', operation? }
  // Ретро-маркира всички transactions match-ващи keyword като желания scope.
  // Полезно когато не си посочил account scope при импорта.
  router.post('/scope/by-keyword', (req, res) => {
    const { keyword, scope, operation } = req.body || {};
    if (!keyword || !['personal','business'].includes(scope)) {
      return res.status(400).json({ error: 'keyword + scope са задължителни' });
    }
    const kw = `%${keyword.toLowerCase()}%`;
    let sql = `UPDATE transactions SET scope = ?
               WHERE (LOWER(контрагент) LIKE ? OR LOWER(основание) LIKE ?)`;
    const params = [scope, kw, kw];
    if (operation) { sql += ' AND operation = ?'; params.push(operation); }
    const r = db.prepare(sql).run(...params);
    // Sync expense_invoices
    db.prepare(`UPDATE expense_invoices
                SET scope = ?
                WHERE bank_tx_id IN (
                  SELECT id FROM transactions
                  WHERE (LOWER(контрагент) LIKE ? OR LOWER(основание) LIKE ?)
                  ${operation ? 'AND operation = ?' : ''}
                )`).run(scope, kw, kw, ...(operation ? [operation] : []));
    res.json({ updated: r.changes });
  });

  // GET /accounts — списък import sessions + scope_map + статистики
  router.get('/accounts', (req, res) => {
    const settingsRow = db.prepare("SELECT value FROM settings WHERE key='account_scope_map'").get();
    let map = {};
    if (settingsRow) { try { map = JSON.parse(settingsRow.value); } catch {} }

    const sessions = db.prepare(`
      SELECT s.id, s.filename, s.tx_count, s.month_from, s.month_to,
             s.account_iban, s.account_scope, s.imported_at,
             SUM(CASE WHEN t.scope='personal' THEN 1 ELSE 0 END) AS tx_personal,
             SUM(CASE WHEN t.scope='business' THEN 1 ELSE 0 END) AS tx_business,
             COUNT(t.id) AS tx_actual
      FROM import_sessions s
      LEFT JOIN transactions t ON t.session_id = s.id
      GROUP BY s.id
      ORDER BY s.imported_at DESC
      LIMIT 50
    `).all();

    const byScope = db.prepare(`
      SELECT scope, COUNT(*) AS count
      FROM transactions
      GROUP BY scope
    `).all();

    res.json({
      account_scope_map: map,
      sessions,
      tx_by_scope: byScope,
    });
  });

  // POST /accounts/mark-and-rebuild
  // Body: { session_id?, iban?, scope }
  // - Ако е подаден session_id → update всички tx-те от тази сесия.
  // - Ако е подаден IBAN → update сесии с този account_iban + запазва в map.
  // - Винаги rebuild-ва personal_income накрая.
  router.post('/accounts/mark-and-rebuild', (req, res) => {
    const { session_id, iban, scope } = req.body || {};
    if (!['personal','business'].includes(scope)) {
      return res.status(400).json({ error: 'scope: personal | business' });
    }
    if (!session_id && !iban) {
      return res.status(400).json({ error: 'session_id или iban е задължителен' });
    }

    let txUpdated = 0;
    let expUpdated = 0;

    if (session_id) {
      const r = db.prepare(`UPDATE transactions SET scope = ? WHERE session_id = ?`).run(scope, Number(session_id));
      txUpdated += r.changes;
      const e = db.prepare(`UPDATE expense_invoices SET scope = ?
                            WHERE bank_tx_id IN (SELECT id FROM transactions WHERE session_id = ?)`).run(scope, Number(session_id));
      expUpdated += e.changes;
      // Маркирай и самата сесия
      db.prepare(`UPDATE import_sessions SET account_scope = ? WHERE id = ?`).run(scope, Number(session_id));
    }

    let savedIban = null;
    if (iban) {
      const ibanUp = String(iban).replace(/\s+/g, '').toUpperCase();
      savedIban = ibanUp;
      // Запази в settings
      const settingsRow = db.prepare("SELECT value FROM settings WHERE key='account_scope_map'").get();
      let map = {};
      if (settingsRow) { try { map = JSON.parse(settingsRow.value); } catch {} }
      map[ibanUp] = scope;
      db.prepare(`INSERT OR REPLACE INTO settings (key, value) VALUES ('account_scope_map', ?)`).run(JSON.stringify(map));

      // Update сесии с този IBAN
      const sessIds = db.prepare(`SELECT id FROM import_sessions WHERE account_iban = ?`).all(ibanUp).map(s => s.id);
      for (const sid of sessIds) {
        const r = db.prepare(`UPDATE transactions SET scope = ? WHERE session_id = ?`).run(scope, sid);
        txUpdated += r.changes;
        const e = db.prepare(`UPDATE expense_invoices SET scope = ?
                              WHERE bank_tx_id IN (SELECT id FROM transactions WHERE session_id = ?)`).run(scope, sid);
        expUpdated += e.changes;
        db.prepare(`UPDATE import_sessions SET account_scope = ? WHERE id = ?`).run(scope, sid);
      }
    }

    // Rebuild personal_income
    const ktRows = db.prepare(`
      SELECT t.* FROM transactions t
      WHERE t.operation = 'Кт'
        AND t.scope = 'personal'
        AND t.категория IN ('заплата','управление','наем','sky_capital','лихва_болгар')
        AND NOT EXISTS (SELECT 1 FROM personal_income pi WHERE pi.bank_tx_id = t.id)
    `).all();
    const insertPi = db.prepare(`INSERT INTO personal_income
      (дата, тип, сума, валута, източник, бележка, bank_tx_id) VALUES (?,?,?,?,?,?,?)`);
    let createdIncome = 0;
    for (const t of ktRows) {
      let pincomeType = 'друго';
      if (t.категория === 'заплата')         pincomeType = 'заплата';
      else if (t.категория === 'управление') pincomeType = 'управление';
      else if (t.категория === 'sky_capital') pincomeType = 'sky_capital';
      else if (t.категория === 'лихва_болгар') pincomeType = 'лихва_болгар';
      insertPi.run(t.дата, pincomeType, t.сума, t.currency || 'EUR',
                   t.контрагент || '', t.основание || '', t.id);
      createdIncome++;
    }

    res.json({
      scope_set: scope,
      iban: savedIban,
      session_id: session_id || null,
      tx_updated: txUpdated,
      expense_invoices_updated: expUpdated,
      personal_income_created: createdIncome,
    });
  });

  // GET /accounts/balances → салдо по сметка в EUR. Котва = последното известно
  // истинско салдо (ръчно / крайно салдо от извлечение / начално салдо), плюс
  // движенията след нея без дублираните между импортите. Виж lib/accountBalances.
  router.get('/accounts/balances', (req, res) => {
    res.json(computeAccountBalances(db));
  });

  // ── Събрани пари срещу остатъка по предварителните договори ──────────────
  // GET /savings → редове (банки по извлечение, Trading 212 на живо, ръчни),
  // общо, металите отделно, цел. Виж lib/savingsSummary.
  router.get('/savings', async (req, res) => {
    try {
      res.json(await savingsSummary(db, { computeWealth, computeAccountBalances }));
    } catch (e) {
      console.error('savings:', e);
      res.status(500).json({ error: e.message });
    }
  });

  const cleanItem = (b, partial) => {
    const out = {};
    if (!partial || b.име !== undefined) {
      const име = String(b.име || '').trim();
      if (!име) throw new Error('Име е задължително');
      out.име = име.slice(0, 120);
    }
    if (!partial || b.сума !== undefined) {
      const сума = Number(String(b.сума ?? '').replace(/\s/g, '').replace(',', '.'));
      if (!Number.isFinite(сума)) throw new Error('Сумата не е число');
      out.сума = Math.round(сума * 100) / 100;
    }
    if (b.към_дата !== undefined) out.към_дата = /^\d{4}-\d{2}-\d{2}$/.test(String(b.към_дата || '')) ? b.към_дата : null;
    if (b.бележка !== undefined) out.бележка = String(b.бележка || '').slice(0, 500);
    if (b.включен !== undefined) out.включен = b.включен ? 1 : 0;
    return out;
  };

  // POST /savings/items { име, сума, към_дата?, бележка? } — сметка, която приложението не вижда
  router.post('/savings/items', (req, res) => {
    try {
      const it = cleanItem(req.body || {}, false);
      const r = db.prepare(`INSERT INTO savings_items (име, сума, към_дата, бележка, включен) VALUES (?, ?, ?, ?, ?)`)
        .run(it.име, it.сума, it.към_дата || new Date().toISOString().slice(0, 10), it.бележка || '', it.включен ?? 1);
      res.json({ ok: true, id: r.lastInsertRowid });
    } catch (e) { res.status(400).json({ error: e.message }); }
  });

  // PUT /savings/items/:id { име?, сума?, към_дата?, бележка?, включен? } — ново салдо
  // без изрична дата → днешна.
  router.put('/savings/items/:id', (req, res) => {
    try {
      const id = Number(req.params.id);
      if (!db.prepare('SELECT id FROM savings_items WHERE id=?').get(id)) return res.status(404).json({ error: 'Няма такъв ред' });
      const it = cleanItem(req.body || {}, true);
      if (it.сума !== undefined && it.към_дата === undefined) it.към_дата = new Date().toISOString().slice(0, 10);
      const keys = Object.keys(it);
      if (!keys.length) return res.status(400).json({ error: 'Няма какво да се промени' });
      db.prepare(`UPDATE savings_items SET ${keys.map(k => `${k}=@${k}`).join(', ')}, updated_at=CURRENT_TIMESTAMP WHERE id=@id`).run({ ...it, id });
      res.json({ ok: true });
    } catch (e) { res.status(400).json({ error: e.message }); }
  });

  router.delete('/savings/items/:id', (req, res) => {
    const r = db.prepare('DELETE FROM savings_items WHERE id=?').run(Number(req.params.id));
    res.json({ ok: true, deleted: r.changes });
  });

  // POST /savings/include { ключ: 'bank:<IBAN>' | 't212', включен: bool }
  router.post('/savings/include', (req, res) => {
    const { ключ, включен } = req.body || {};
    if (!/^(bank:[A-Z0-9]+|t212)$/.test(String(ключ || ''))) return res.status(400).json({ error: 'Невалиден ключ' });
    const list = loadExclude(db).filter(k => k !== ключ);
    if (!включен) list.push(ключ);
    saveExclude(db, list);
    res.json({ ok: true, изключени: list });
  });

  // POST /accounts/baseline { iban, opening, as_of }
  // Manual override на началния баланс на сметка. Полезно когато:
  //  - PDF-ите не съдържат opening_balance
  //  - Балансът в системата не съвпада с реалния по сметка → задаваш реалния
  router.post('/accounts/baseline', (req, res) => {
    const { iban, opening, as_of } = req.body || {};
    if (!iban || opening === undefined) {
      return res.status(400).json({ error: 'iban + opening са задължителни' });
    }
    const ibanUp = String(iban).replace(/\s+/g, '').toUpperCase();
    const row = db.prepare("SELECT value FROM settings WHERE key='account_baseline'").get();
    let map = {};
    if (row) { try { map = JSON.parse(row.value); } catch {} }
    map[ibanUp] = { opening: Number(opening), as_of: as_of || new Date().toISOString().slice(0, 10) };
    db.prepare(`INSERT OR REPLACE INTO settings (key, value) VALUES ('account_baseline', ?)`).run(JSON.stringify(map));
    res.json({ ok: true, iban: ibanUp, baseline: map[ibanUp] });
  });

  // POST /internal-transfers/detect (?dry=1) — намира преводи между СОБСТВЕНИ
  // сметки и ги маркира 'вътрешен_превод' (balance-neutral, извън P&L).
  // Критерии (консервативни — НЕ по 'захранване', наематели плащат така!):
  //  - основанието/контрагентът съдържа някой от собствените IBAN-и, ИЛИ
  //  - изрично 'между собствени сметки', ИЛИ контрагентът е собственото име.
  router.post('/internal-transfers/detect', (req, res) => {
    try {
      const dry = req.query.dry === '1' || req.body?.dry === true;
      const settingsRow = db.prepare("SELECT value FROM settings WHERE key='account_scope_map'").get();
      let ownIbans = [];
      if (settingsRow) { try { ownIbans = Object.keys(JSON.parse(settingsRow.value)); } catch {} }
      const OWN_NAMES = /ИВО\s+ЛАЗАРОВ|IVO\s+LAZAROV/i;
      const EXPLICIT = /МЕЖДУ СОБСТВЕНИ СМЕТКИ|OWN ACCOUNTS TRANSFER/i;

      const all = db.prepare("SELECT id, дата, сума, currency, operation, категория, контрагент, основание FROM transactions WHERE категория != 'вътрешен_превод'").all();
      const hits = all.filter(t => {
        const blob = ((t.основание || '') + ' ' + (t.контрагент || '')).toUpperCase().replace(/\s+/g, '');
        if (ownIbans.some(ib => blob.includes(ib))) return true;
        if (EXPLICIT.test((t.основание || ''))) return true;
        if (OWN_NAMES.test((t.контрагент || ''))) return true;
        return false;
      });

      if (!dry) {
        const upd = db.prepare("UPDATE transactions SET категория='вътрешен_превод' WHERE id=?");
        const run = db.transaction(list => list.forEach(t => upd.run(t.id)));
        run(hits);
        // махни погрешно създадени personal_income от тези tx
        const del = db.prepare('DELETE FROM personal_income WHERE bank_tx_id=?');
        for (const t of hits) { try { del.run(t.id); } catch (_) {} }
      }
      res.json({
        ok: true, dry, matched: hits.length,
        preview: hits.slice(0, 30).map(t => ({ id: t.id, дата: t.дата, сума: t.сума, валута: t.currency, оп: t.operation, бивша: t.категория, контрагент: (t.контрагент || '').slice(0, 24), основание: (t.основание || '').slice(0, 40) })),
      });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // GET /last-month → връща последния месец с personal_income или
  // personal expense_invoices. По default за UI picker.
  router.get('/last-month', (req, res) => {
    const lastIncome = db.prepare(`SELECT MAX(strftime('%Y-%m', дата)) AS m FROM personal_income`).get();
    const lastExpense = db.prepare(`SELECT MAX(месец) AS m FROM expense_invoices WHERE scope='personal'`).get();
    const a = lastIncome?.m || '';
    const b = lastExpense?.m || '';
    const last = a > b ? a : b;
    res.json({ месец: last || new Date().toISOString().slice(0, 7) });
  });

  // GET /summary/timeline?months=12 → месечни суми за последните N месеца
  // Тренд по месеци — същият сметач като /summary (преди броеше всички лични
  // разходни записи, вкл. заемите към Скай и вноските, и смесваше лв с €).
  router.get('/summary/timeline', (req, res) => {
    res.json(personalTimeline(db, req.query.months));
  });

  // GET /debug/duplicates — намира групи tx с еднаква дата+сума+operation
  // но различен контрагент (потенциално duplicate-нати поради whitespace
  // или вариации в име).
  router.get('/debug/duplicates', (req, res) => {
    const groups = db.prepare(`
      SELECT дата, ROUND(сума,2) AS сума, operation, COUNT(*) AS брой,
             GROUP_CONCAT(id) AS ids,
             GROUP_CONCAT(контрагент, '|') AS contractors,
             GROUP_CONCAT(session_id) AS sessions
      FROM transactions
      WHERE дата IS NOT NULL AND сума > 0
      GROUP BY дата, ROUND(сума, 2), operation
      HAVING COUNT(*) > 1
      ORDER BY сума DESC, дата DESC
      LIMIT 100
    `).all();
    res.json({
      groups,
      total_dup_groups: groups.length,
      total_dup_tx: groups.reduce((s, g) => s + g.брой, 0),
      total_dup_amount: groups.reduce((s, g) => s + g.сума * (g.брой - 1), 0),
    });
  });

  // GET /debug/tx?amount=X&date=Y → tx-те match-ващи сумата/датата
  router.get('/debug/tx', (req, res) => {
    const conds = ['1=1'];
    const params = [];
    if (req.query.amount) {
      conds.push('ABS(сума - ?) < 1');
      params.push(Number(req.query.amount));
    }
    if (req.query.date) {
      conds.push('дата = ?');
      params.push(req.query.date);
    }
    if (req.query.contractor) {
      conds.push('LOWER(контрагент) LIKE ?');
      params.push(`%${req.query.contractor.toLowerCase()}%`);
    }
    const rows = db.prepare(`
      SELECT id, session_id, дата, контрагент, основание, сума, operation,
             категория, scope
      FROM transactions
      WHERE ${conds.join(' AND ')}
      ORDER BY дата DESC, id DESC
      LIMIT 100
    `).all(...params);
    res.json({ count: rows.length, transactions: rows });
  });

  // GET /debug/personal-income → списък личн доходи
  router.get('/debug/personal-income', (req, res) => {
    const rows = db.prepare(`
      SELECT pi.id, pi.дата, pi.тип, pi.сума, pi.валута, pi.източник,
             pi.bank_tx_id, t.контрагент AS tx_контрагент, t.session_id
      FROM personal_income pi
      LEFT JOIN transactions t ON t.id = pi.bank_tx_id
      ORDER BY pi.дата DESC, pi.id DESC
      LIMIT 100
    `).all();
    res.json({ count: rows.length, incomes: rows });
  });

  // POST /debug/fix-loan-amounts
  // Намира tx-те с year-merge bug — основание завършва с "/DD.MM." (truncated,
  // без YY защото е било слято с амоунта). Опитва да намери "сибилинг" tx
  // със същия loan number и правилна сума → ако има, изтрива buggy-то;
  // ако няма, поправя амоунта (приема YY=24 от loan дата).
  router.post('/debug/fix-loan-amounts', (req, res) => {
    const candidates = db.prepare(`
      SELECT id, session_id, дата, сума, основание, контрагент
      FROM transactions
      WHERE operation = 'Дт'
        AND основание LIKE '%ПОГАСЯВАНЕ%'
        AND (
          сума >= 10000
          OR основание GLOB '*/__.__.'
        )
    `).all();

    // Buggy = основание завършва с "/DD.MM." (точка след месеца, без година)
    const buggyRe = /\/(\d{2})\.(\d{2})\.$/;

    const upd = db.prepare('UPDATE transactions SET сума = ? WHERE id = ?');
    const updExp = db.prepare('UPDATE expense_invoices SET amount = ? WHERE bank_tx_id = ?');
    const delTx = db.prepare('DELETE FROM transactions WHERE id = ?');
    const delExp = db.prepare('DELETE FROM expense_invoices WHERE bank_tx_id = ?');
    const findSibling = db.prepare(`
      SELECT id, сума, основание FROM transactions
      WHERE дата = ? AND operation = 'Дт'
        AND основание LIKE ?
        AND id != ?
        AND ABS(сума - ?) < 0.02
    `);

    const fixed = [];
    const deleted = [];

    const doFix = db.transaction(() => {
      for (const tx of candidates) {
        const osn = tx.основание || '';
        const m = osn.match(buggyRe);
        if (!m) continue;
        const dd = m[1], mm = m[2];
        // Predict real amount: assume YY=24 (loans started 2024)
        // wrong = YY*1000 + real → real = wrong - YY*1000
        let realAmount = null;
        for (const yy of [24, 23, 22, 25]) {
          if (tx.сума >= yy * 1000 && tx.сума < (yy + 1) * 1000) {
            realAmount = Number((tx.сума - yy * 1000).toFixed(2));
            break;
          }
        }
        if (realAmount === null) continue;

        // Извлечи loan number от основание (между "902-" и "/")
        const loanM = osn.match(/902-(\d+)/);
        const loanNum = loanM ? loanM[1] : null;

        // Търси sibling с правилна сума и същи loan number
        let sibling = null;
        if (loanNum) {
          sibling = findSibling.get(tx.дата, `%902-${loanNum}%`, tx.id, realAmount);
        }

        if (sibling) {
          // Дубликат → изтрий buggy-то
          delExp.run(tx.id);
          delTx.run(tx.id);
          deleted.push({ id: tx.id, дата: tx.дата, основание: osn.slice(0, 60), сума: tx.сума, sibling_id: sibling.id, sibling_сума: sibling.сума });
        } else {
          // Няма sibling → поправи амоунта
          upd.run(realAmount, tx.id);
          updExp.run(realAmount, tx.id);
          fixed.push({ id: tx.id, дата: tx.дата, основание: osn.slice(0, 60), старо: tx.сума, ново: realAmount });
        }
      }
    });
    doFix();

    res.json({
      fixed_count: fixed.length,
      deleted_count: deleted.length,
      examples_fixed: fixed.slice(0, 5),
      examples_deleted: deleted.slice(0, 5),
      total_correction: fixed.reduce((s, f) => s + (f.старо - f.ново), 0)
                      + deleted.reduce((s, d) => s + d.сума, 0),
    });
  });

  // POST /debug/wipe-imports — изтрива ВСИЧКИ импортирани bank данни.
  // Запазва: settings (включително account_scope_map и custom_categories),
  // tx_rules (заучените правила), properties, contracts, и т.н.
  // Изтрива: transactions, import_sessions, expense_invoices (от bank), personal_income (от bank).
  // ВНИМАНИЕ: Ръчно въведени expense_invoices/personal_income също се трият.
  router.post('/debug/wipe-imports', (req, res) => {
    const counts = {};
    const doWipe = db.transaction(() => {
      counts.personal_income = db.prepare('DELETE FROM personal_income').run().changes;
      counts.expense_invoices = db.prepare('DELETE FROM expense_invoices').run().changes;
      counts.transactions = db.prepare('DELETE FROM transactions').run().changes;
      counts.import_sessions = db.prepare('DELETE FROM import_sessions').run().changes;
    });
    doWipe();
    res.json({ wiped: counts, total: Object.values(counts).reduce((s, v) => s + v, 0) });
  });

  // POST /debug/delete-duplicates — изтрива дубликати (запазва най-стария id)
  // Връща списък изтрити. Преди delete прави cleanup на свързаните
  // personal_income/expense_invoices.
  router.post('/debug/delete-duplicates', (req, res) => {
    const groups = db.prepare(`
      SELECT дата, ROUND(сума,2) AS сума, operation, COUNT(*) AS брой,
             MIN(id) AS keep_id,
             GROUP_CONCAT(id) AS all_ids,
             GROUP_CONCAT(контрагент, '|') AS contractors
      FROM transactions
      WHERE дата IS NOT NULL AND сума > 0
      GROUP BY дата, ROUND(сума, 2), operation
      HAVING COUNT(*) > 1
    `).all();

    const deletedIds = [];
    const doDelete = db.transaction(() => {
      for (const g of groups) {
        const ids = g.all_ids.split(',').map(Number);
        const toDelete = ids.filter(id => id !== g.keep_id);
        for (const id of toDelete) {
          db.prepare('DELETE FROM personal_income WHERE bank_tx_id = ?').run(id);
          db.prepare('DELETE FROM expense_invoices WHERE bank_tx_id = ?').run(id);
          db.prepare('DELETE FROM transactions WHERE id = ?').run(id);
          deletedIds.push(id);
        }
      }
    });
    doDelete();
    res.json({ deleted_count: deletedIds.length, deleted_ids: deletedIds });
  });

  return router;
};

module.exports.INCOME_TYPES = INCOME_TYPES;
