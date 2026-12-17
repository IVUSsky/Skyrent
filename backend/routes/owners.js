// Собственици на имоти — Agency функция (capability 'multi_owner').
// Агенцията управлява чужди портфейли: всеки имот може да има собственик.
// CRUD; при изтриване имотите се отвързват (owner_id → NULL), не се трият.
//
// Собственик може да издава фактурите за своите имоти (issues_invoices=1):
// тогава фактурите излизат от негово име, със собствена номерация
// (lib/invoiceIssuer.js). Изисква име + ЕИК/ЕГН и база, в която номерът е
// уникален по издател (миграцията го прави за всички организации без org 1).

const express = require('express');
const { peekOwnerNumber, setOwnerCounter, supportsOwnerNumbering } = require('../lib/invoiceIssuer');

const TEXT_FIELDS = ['egn_eik', 'email', 'phone', 'iban', 'notes', 'vat_number', 'mol', 'address', 'bic', 'bank', 'kontrolisi_email'];

module.exports = function (db) {
  const router = express.Router();

  // Проверките при включено издаване — връща текст на грешка или null.
  function issuingError(o) {
    if (Number(o.issues_invoices) !== 1) return null;
    if (!supportsOwnerNumbering(db)) return 'Издаването от името на собственик не е налично за тази организация.';
    if (!String(o.name || '').trim() || !String(o.egn_eik || '').trim()) return 'За да издава фактури, собственикът трябва да има име и ЕИК/ЕГН.';
    const rate = Number(o.vat_rate);
    if (!Number.isFinite(rate) || rate < 0 || rate > 100) return 'Ставката на ДДС трябва да е между 0 и 100.';
    if (rate > 0 && !String(o.vat_number || '').trim()) return 'При ставка на ДДС попълнете ДДС номера на собственика.';
    return null;
  }

  function normalize(src, cur = {}) {
    const v = (k) => (src[k] !== undefined ? src[k] : cur[k]);
    const out = { name: String(v('name') || '').trim() };
    for (const k of TEXT_FIELDS) out[k] = String(v(k) == null ? '' : v(k)).trim();
    out.issues_invoices = v('issues_invoices') ? 1 : 0;
    const rate = v('vat_rate');
    out.vat_rate = rate === undefined || rate === null || rate === '' ? 0 : Number(rate);
    return out;
  }

  router.get('/', (req, res) => {
    const owners = db.prepare('SELECT * FROM owners ORDER BY name').all();
    const counts = {};
    try {
      db.prepare('SELECT owner_id, COUNT(*) AS c FROM properties WHERE owner_id IS NOT NULL GROUP BY owner_id')
        .all().forEach(r => { counts[r.owner_id] = r.c; });
    } catch (_) {}
    const issued = {};
    try {
      db.prepare('SELECT issuer_owner_id AS id, COUNT(*) AS c FROM rent_invoices WHERE issuer_owner_id IS NOT NULL GROUP BY issuer_owner_id')
        .all().forEach(r => { issued[r.id] = r.c; });
    } catch (_) {}
    res.json(owners.map(o => ({
      ...o,
      property_count: counts[o.id] || 0,
      invoice_count: issued[o.id] || 0,
      numbering: peekOwnerNumber(db, o.id),
    })));
  });

  router.post('/', (req, res) => {
    const o = normalize(req.body || {});
    if (!o.name) return res.status(400).json({ error: 'Името е задължително' });
    const err = issuingError(o);
    if (err) return res.status(400).json({ error: err });
    const r = db.prepare(`INSERT INTO owners (name, ${TEXT_FIELDS.join(', ')}, issues_invoices, vat_rate)
      VALUES (?, ${TEXT_FIELDS.map(() => '?').join(', ')}, ?, ?)`)
      .run(o.name, ...TEXT_FIELDS.map(k => o[k]), o.issues_invoices, o.vat_rate);
    res.status(201).json({ id: r.lastInsertRowid });
  });

  router.patch('/:id', (req, res) => {
    const cur = db.prepare('SELECT * FROM owners WHERE id=?').get(req.params.id);
    if (!cur) return res.status(404).json({ error: 'Не е намерен' });
    const o = normalize(req.body || {}, cur);
    if (!o.name) return res.status(400).json({ error: 'Името е задължително' });
    const err = issuingError(o);
    if (err) return res.status(400).json({ error: err });
    db.prepare(`UPDATE owners SET name=?, ${TEXT_FIELDS.map(k => `${k}=?`).join(', ')}, issues_invoices=?, vat_rate=? WHERE id=?`)
      .run(o.name, ...TEXT_FIELDS.map(k => o[k]), o.issues_invoices, o.vat_rate, req.params.id);
    res.json({ ok: true });
  });

  // Номерация на собственика: последен издаден номер → следващ.
  router.get('/:id/numbering', (req, res) => {
    const cur = db.prepare('SELECT id FROM owners WHERE id=?').get(req.params.id);
    if (!cur) return res.status(404).json({ error: 'Не е намерен' });
    res.json(peekOwnerNumber(db, cur.id));
  });

  // Продължаване на серия, започната другаде: { last: 456 } → следващата е 0000000457.
  router.put('/:id/numbering', (req, res) => {
    const cur = db.prepare('SELECT id FROM owners WHERE id=?').get(req.params.id);
    if (!cur) return res.status(404).json({ error: 'Не е намерен' });
    try { res.json(setOwnerCounter(db, cur.id, req.body?.last)); }
    catch (e) { res.status(400).json({ error: e.message }); }
  });

  router.delete('/:id', (req, res) => {
    // Издадените документи пазят издателя си — без него PDF-ът, КИ и
    // експортът към счетоводителя не могат да се възстановят.
    let issued = 0;
    try { issued = db.prepare('SELECT COUNT(*) AS c FROM rent_invoices WHERE issuer_owner_id=?').get(req.params.id).c; } catch (_) {}
    if (issued > 0) return res.status(400).json({ error: `Собственикът има ${issued} издадени документа и не може да се изтрие. Изключете издаването на фактури вместо това.` });
    try { db.prepare('UPDATE properties SET owner_id=NULL WHERE owner_id=?').run(req.params.id); } catch (_) {}
    db.prepare('DELETE FROM owners WHERE id=?').run(req.params.id);
    res.json({ ok: true });
  });

  return router;
};
