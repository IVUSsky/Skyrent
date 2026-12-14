// /api/personal/spending — къде отидоха парите по месеци (lib/spending.js).
//
//   GET    /?month=ГГГГ-ММ        разбивката (без month — миналият месец)
//   PUT    /tags                 { ids:[…], група?, бележка? } — за какво е това плащане
//   GET    /rules                правилата „винаги в тази група“
//   POST   /rules                { ключ, име, група } — за всички плащания при търговеца
//   DELETE /rules/:id
//
// Пише само в spend_tags / spend_rules — transactions не се пипат.

const express = require('express');
const { spendingForMonth, ensureSpendTables, GROUPS } = require('../lib/spending');

const GROUP_KEYS = new Set(GROUPS.map(g => g.ключ));
const MONTH_RX = /^\d{4}-(0[1-9]|1[0-2])$/;

function prevMonth(now = new Date()) {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  return d.toISOString().slice(0, 7);
}

module.exports = function (db) {
  const router = express.Router();

  router.use((req, res, next) => {
    if (req.user?.role === 'tenant') return res.status(403).json({ error: 'Само за администратори' });
    ensureSpendTables(db);
    next();
  });

  router.get('/', (req, res) => {
    const month = req.query.month || prevMonth();
    if (!MONTH_RX.test(month)) return res.status(400).json({ error: 'Месецът е ГГГГ-ММ' });
    try {
      res.json(spendingForMonth(db, { month }));
    } catch (e) {
      console.error('spending:', e);
      res.status(500).json({ error: e.message });
    }
  });

  router.put('/tags', (req, res) => {
    const { ids, група, бележка } = req.body || {};
    const list = [...new Set((Array.isArray(ids) ? ids : []).map(Number).filter(Number.isInteger))];
    if (!list.length) return res.status(400).json({ error: 'Няма избрани плащания' });
    if (група !== undefined && група !== null && група !== '' && !GROUP_KEYS.has(група)) {
      return res.status(400).json({ error: 'Няма такава група' });
    }
    if (бележка !== undefined && String(бележка).length > 300) return res.status(400).json({ error: 'Бележката е до 300 знака' });
    const known = new Set(db.prepare(`SELECT id FROM transactions WHERE id IN (${list.map(() => '?').join(',')})`).all(...list).map(r => r.id));
    const missing = list.filter(id => !known.has(id));
    if (missing.length) return res.status(404).json({ error: `Няма такива движения: ${missing.join(', ')}` });

    const get = db.prepare('SELECT група, бележка FROM spend_tags WHERE tx_id = ?');
    const put = db.prepare(`INSERT INTO spend_tags (tx_id, група, бележка, updated_at) VALUES (?, ?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(tx_id) DO UPDATE SET група = excluded.група, бележка = excluded.бележка, updated_at = CURRENT_TIMESTAMP`);
    const del = db.prepare('DELETE FROM spend_tags WHERE tx_id = ?');
    db.transaction(() => {
      for (const id of list) {
        const old = get.get(id) || {};
        const g = група === undefined ? (old.група || null) : (група || null);
        const n = бележка === undefined ? (old.бележка || '') : String(бележка || '').trim();
        if (!g && !n) del.run(id);
        else put.run(id, g, n);
      }
    })();
    res.json({ ok: true, брой: list.length });
  });

  router.get('/rules', (req, res) => {
    res.json(db.prepare('SELECT id, ключ, име, група, created_at FROM spend_rules ORDER BY име').all());
  });

  router.post('/rules', (req, res) => {
    const { ключ, име, група } = req.body || {};
    const key = String(ключ || '').trim().toUpperCase();
    if (!key) return res.status(400).json({ error: 'Липсва търговецът' });
    if (!GROUP_KEYS.has(група)) return res.status(400).json({ error: 'Няма такава група' });
    db.prepare(`INSERT INTO spend_rules (ключ, име, група) VALUES (?, ?, ?)
      ON CONFLICT(ключ) DO UPDATE SET група = excluded.група, име = excluded.име`).run(key, String(име || key).slice(0, 80), група);
    res.json(db.prepare('SELECT id, ключ, име, група FROM spend_rules WHERE ключ = ?').get(key));
  });

  router.delete('/rules/:id', (req, res) => {
    const r = db.prepare('DELETE FROM spend_rules WHERE id = ?').run(Number(req.params.id));
    if (!r.changes) return res.status(404).json({ error: 'Няма такова правило' });
    res.json({ ok: true });
  });

  return router;
};
