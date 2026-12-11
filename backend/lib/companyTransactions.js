// Движенията по фирмените сметки — общо за годишния отчет и за счетоводителя.
//
// Фирмени = IBAN-ите, които в account_scope_map са 'business'. Без такава
// карта (организация, която не я е настроила) — всички импортирани движения
// със scope 'business' (без ръчните записи без сесия, които са наеми в брой и
// не минават през банка). Личните сметки никога не влизат.

function readJsonSetting(db, key) {
  try {
    const row = db.prepare('SELECT value FROM settings WHERE key=?').get(key);
    return row && row.value ? JSON.parse(row.value) : null;
  } catch (_) { return null; }
}

function businessIbans(db) {
  const map = readJsonSetting(db, 'account_scope_map') || {};
  return Object.entries(map).filter(([, s]) => s === 'business').map(([iban]) => iban);
}

function companyTransactions(db, fromDate, toDate) {
  const ibans = businessIbans(db);
  const cols = `t.id, t.дата, t.месец, t.контрагент, t.основание, t.сума, t.operation, t.категория,
                t.property_id, t.currency, t.scope, t.session_id`;
  if (ibans.length) {
    return {
      source: 'accounts', ibans,
      rows: db.prepare(`SELECT ${cols}, s.account_iban FROM transactions t JOIN import_sessions s ON s.id = t.session_id
        WHERE s.account_iban IN (${ibans.map(() => '?').join(',')}) AND t.дата >= ? AND t.дата <= ?
        ORDER BY t.дата, t.id`).all(...ibans, fromDate, toDate),
    };
  }
  return {
    source: 'scope', ibans: [],
    rows: db.prepare(`SELECT ${cols} FROM transactions t
      WHERE t.session_id IS NOT NULL AND COALESCE(t.scope,'business')='business' AND t.дата >= ? AND t.дата <= ?
      ORDER BY t.дата, t.id`).all(fromDate, toDate),
  };
}

module.exports = { readJsonSetting, businessIbans, companyTransactions };
