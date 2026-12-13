// Качените от портала на НАП файлове по ДДС — по един ред на данъчен период.
//
// Пазят се самите файлове (както са свалени), не прочетеното от тях: всяко
// показване ги чете наново (lib/vatFiles.js), така че поправка в четенето важи
// и за вече каченото. Качване на част (само DEKLAR, после POKUPKI) се слива с
// каченото досега и се проверява кръстосано наново, преди да се запише.

const { buildPeriod, VatFileError } = require('./vatFiles');

const COL = { DEKLAR: 'deklar', PRODAGBI: 'prodagbi', POKUPKI: 'pokupki', VIES: 'vies' };

function ensureVatTables(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS vat_periods (
    period TEXT PRIMARY KEY,
    vat_id TEXT,
    deklar BLOB,
    prodagbi BLOB,
    pokupki BLOB,
    vies BLOB,
    names TEXT,
    uploaded_at TEXT,
    uploaded_by TEXT
  )`);
}

function gotOf(row) {
  const got = {};
  if (!row) return got;
  for (const [k, c] of Object.entries(COL)) if (row[c]) got[k] = Buffer.from(row[c]);
  return got;
}

const digits = (s) => String(s || '').replace(/\D/g, '');

function storedPeriods(db, year) {
  const rows = year
    ? db.prepare('SELECT period FROM vat_periods WHERE period LIKE ? ORDER BY period').all(`${year}%`)
    : db.prepare('SELECT period FROM vat_periods ORDER BY period').all();
  return rows.map(r => r.period);
}

// → { period, vat_id, decl, sales, purch, vies, meta } или null
function loadPeriod(db, period) {
  const row = db.prepare('SELECT * FROM vat_periods WHERE period = ?').get(period);
  if (!row) return null;
  const meta = {
    files: Object.keys(gotOf(row)), names: safeJson(row.names) || {},
    uploaded_at: row.uploaded_at, uploaded_by: row.uploaded_by,
  };
  try {
    return { ...buildPeriod(gotOf(row)), meta };
  } catch (err) {
    // Записано е само след проверка, така че това значи променено четене.
    return { period, vat_id: row.vat_id, meta, error: err.message };
  }
}

function safeJson(s) { try { return s ? JSON.parse(s) : null; } catch (_) { return null; } }

// bundles/names — от readBundles; expectVat — ДДС номерът на фирмата (настройки
// → „Издател"). Всеки период се проверява и записва поотделно.
function savePeriods(db, { bundles, names = {} }, { expectVat, user } = {}) {
  const results = [];
  for (const period of Object.keys(bundles).sort()) {
    const got = bundles[period];
    try {
      const row = db.prepare('SELECT * FROM vat_periods WHERE period = ?').get(period);
      const merged = { ...gotOf(row), ...got };
      const res = buildPeriod(merged);
      if (expectVat && digits(res.vat_id) && digits(res.vat_id) !== digits(expectVat)) {
        throw new VatFileError(`файловете са на ДДС номер ${res.vat_id}, а фирмата в Настройки е с ${expectVat}`);
      }
      const allNames = { ...(safeJson(row && row.names) || {}), ...(names[period] || {}) };
      const now = new Date().toISOString();
      db.prepare(`INSERT INTO vat_periods (period, vat_id, deklar, prodagbi, pokupki, vies, names, uploaded_at, uploaded_by)
        VALUES (@period, @vat_id, @deklar, @prodagbi, @pokupki, @vies, @names, @at, @by)
        ON CONFLICT(period) DO UPDATE SET vat_id=@vat_id, deklar=@deklar, prodagbi=@prodagbi, pokupki=@pokupki,
          vies=@vies, names=@names, uploaded_at=@at, uploaded_by=@by`).run({
        period, vat_id: res.vat_id || '',
        deklar: merged.DEKLAR || null, prodagbi: merged.PRODAGBI || null,
        pokupki: merged.POKUPKI || null, vies: merged.VIES || null,
        names: JSON.stringify(allNames), at: now, by: user || '',
      });
      results.push({ period, ok: true, added: Object.keys(got).sort(), files: Object.keys(merged).sort() });
    } catch (err) {
      if (!(err instanceof VatFileError)) throw err;
      results.push({ period, ok: false, error: err.message });
    }
  }
  return results;
}

function deletePeriod(db, period) {
  return db.prepare('DELETE FROM vat_periods WHERE period = ?').run(period).changes;
}

module.exports = { ensureVatTables, storedPeriods, loadPeriod, savePeriods, deletePeriod };
