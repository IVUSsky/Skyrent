// Кой издава фактурата — организацията или собственикът на имота.
//
// Agency (capability multi_owner): агенцията управлява имоти на различни
// собственици и всяка фактура трябва да излезе от името на собственика на
// обекта, със СОБСТВЕНА поредна номерация (чл. 114 ЗДДС — 10 цифри,
// последователно за всеки издател).
//
// Собственик издава фактури само когато е изрично включен
// (owners.issues_invoices = 1). Иначе — както досега: settings.issuer на
// организацията и нейните две серии (lib/invoiceNumber.js).
//
// rent_invoices.issuer_owner_id пази кой е издал документа. NULL = организацията.
// Кредитното известие наследява издателя на фактурата; редакцията и повторното
// генериране на PDF ползват издателя от записа, не текущия собственик на имота.

const { getIssuer } = require('./branding');
const { nextInvoiceNumber } = require('./invoiceNumber');

function ownerRow(db, ownerId) {
  if (!ownerId) return null;
  try { return db.prepare('SELECT * FROM owners WHERE id=?').get(ownerId) || null; }
  catch (_) { return null; } // база без таблица owners
}

// Данните на собственика във формата на settings.issuer (генераторът на PDF
// и CSV експортът ги четат по едни и същи ключове).
function ownerAsIssuer(o) {
  return {
    name:       o.name || '',
    eik:        o.egn_eik || '',
    vat_number: o.vat_number || '',
    mol:        o.mol || '',
    address:    o.address || '',
    iban:       o.iban || '',
    bic:        o.bic || '',
    bank:       o.bank || '',
    email:      o.email || '',
    phone:      o.phone || '',
    vat_rate:   o.vat_rate != null && o.vat_rate !== '' ? Number(o.vat_rate) : 0,
    owner_id:   o.id,
  };
}

// Издателят за НОВ документ по имот.
function issuerForProperty(db, propertyId) {
  if (propertyId) {
    let prop = null;
    try { prop = db.prepare('SELECT owner_id FROM properties WHERE id=?').get(propertyId); } catch (_) {}
    const o = prop && prop.owner_id ? ownerRow(db, prop.owner_id) : null;
    if (o && Number(o.issues_invoices) === 1) return { issuer: ownerAsIssuer(o), ownerId: o.id };
  }
  return { issuer: getIssuer(db), ownerId: null };
}

// Издателят на ВЕЧЕ издаден документ — по записа, независимо дали после
// имотът е сменил собственика или собственикът е спрял да издава.
function issuerForInvoice(db, inv) {
  if (inv && inv.issuer_owner_id) {
    const o = ownerRow(db, inv.issuer_owner_id);
    if (!o) throw new Error(`Собственикът (№ ${inv.issuer_owner_id}), издал документ ${inv.invoice_number}, липсва`);
    return { issuer: ownerAsIssuer(o), ownerId: o.id };
  }
  return { issuer: getIssuer(db), ownerId: null };
}

function ownerCounterKey(ownerId) { return `invoice_counter_owner_${Number(ownerId)}`; }

function readOwnerCounter(db, ownerId) {
  const row = db.prepare('SELECT value FROM settings WHERE key=?').get(ownerCounterKey(ownerId));
  if (!row || row.value == null || String(row.value).trim() === '') return 0;
  const n = parseInt(String(row.value).replace(/"/g, ''), 10);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

// Следващият номер: серията на собственика (една за всички негови документи)
// или серията на организацията (наем / друго).
function nextDocNumber(db, { ownerId = null, rent = false } = {}) {
  if (!ownerId) return nextInvoiceNumber(db, { rent });
  const next = readOwnerCounter(db, ownerId) + 1;
  db.prepare('INSERT OR REPLACE INTO settings (key,value) VALUES (?,?)').run(ownerCounterKey(ownerId), String(next));
  return String(next).padStart(10, '0');
}

function peekOwnerNumber(db, ownerId) {
  const last = readOwnerCounter(db, ownerId);
  return { last, next_number: String(last + 1).padStart(10, '0') };
}

// Задава последния издаден номер (продължаване на серия, започната другаде).
// Отказва, ако следващият номер вече съществува при този собственик.
function setOwnerCounter(db, ownerId, last) {
  const n = Number(last);
  if (!Number.isInteger(n) || n < 0 || n > 9999999998) throw new Error('Номерът трябва да е цяло число от 0 до 9999999998');
  const nextNum = String(n + 1).padStart(10, '0');
  const clash = db.prepare('SELECT 1 FROM rent_invoices WHERE issuer_owner_id=? AND invoice_number=?').get(ownerId, nextNum);
  if (clash) throw new Error(`Номер ${nextNum} вече е издаден от този собственик`);
  db.prepare('INSERT OR REPLACE INTO settings (key,value) VALUES (?,?)').run(ownerCounterKey(ownerId), String(n));
  return peekOwnerNumber(db, ownerId);
}

// Може ли базата да пази еднакви номера при различни издатели.
// Старата схема има invoice_number TEXT UNIQUE (за цялата организация);
// миграцията го сменя с уникален индекс по (издател, номер) — само за org ≠ 1.
function supportsOwnerNumbering(db) {
  try {
    const row = db.prepare("SELECT sql FROM main.sqlite_master WHERE type='table' AND name='rent_invoices'").get();
    return !!row && !/invoice_number\s+TEXT\s+UNIQUE/i.test(row.sql);
  } catch (_) { return false; }
}

// Миграция: маха UNIQUE от колоната invoice_number (SQLite не може без
// пресъздаване на таблицата) и слага уникален индекс по (издател, номер).
// Idempotent. Вика се само за org ≠ 1 (виж db/migrations.js).
function relaxInvoiceNumberUnique(db) {
  const row = db.prepare("SELECT sql FROM main.sqlite_master WHERE type='table' AND name='rent_invoices'").get();
  if (!row) return false;
  let changed = false;
  if (/invoice_number\s+TEXT\s+UNIQUE/i.test(row.sql)) {
    const createSql = row.sql
      .replace(/^CREATE TABLE\s+"?rent_invoices"?/i, 'CREATE TABLE rent_invoices_new')
      .replace(/invoice_number\s+TEXT\s+UNIQUE/i, 'invoice_number TEXT');
    const indexes = db.prepare("SELECT sql FROM main.sqlite_master WHERE type='index' AND tbl_name='rent_invoices' AND sql IS NOT NULL").all();
    const cols = db.prepare('PRAGMA main.table_info(rent_invoices)').all().map(c => `"${c.name}"`).join(', ');
    db.transaction(() => {
      db.exec(createSql);
      db.exec(`INSERT INTO main.rent_invoices_new (${cols}) SELECT ${cols} FROM main.rent_invoices`);
      db.exec('DROP TABLE main.rent_invoices');
      db.exec('ALTER TABLE main.rent_invoices_new RENAME TO rent_invoices');
      for (const i of indexes) db.exec(i.sql);
    })();
    changed = true;
  }
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS ux_rent_invoices_issuer_number ON rent_invoices (COALESCE(issuer_owner_id, 0), invoice_number)');
  return changed;
}

module.exports = {
  ownerAsIssuer, issuerForProperty, issuerForInvoice,
  nextDocNumber, peekOwnerNumber, setOwnerCounter, ownerCounterKey,
  supportsOwnerNumbering, relaxInvoiceNumberUnique,
};
