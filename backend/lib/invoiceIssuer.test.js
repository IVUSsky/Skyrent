const Database = require('better-sqlite3');
const {
  issuerForProperty, issuerForInvoice, nextDocNumber, peekOwnerNumber, setOwnerCounter,
  supportsOwnerNumbering, relaxInvoiceNumberUnique,
} = require('./invoiceIssuer');

// Минимална org база: схемата на rent_invoices е като в db/migrations.js
// (оригиналното CREATE + по-късните ALTER-и).
function makeDb() {
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT)`);
  db.exec(`CREATE TABLE owners (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, egn_eik TEXT DEFAULT '',
    email TEXT DEFAULT '', phone TEXT DEFAULT '', iban TEXT DEFAULT '', notes TEXT DEFAULT '',
    issues_invoices INTEGER DEFAULT 0, vat_number TEXT DEFAULT '', mol TEXT DEFAULT '', address TEXT DEFAULT '',
    bic TEXT DEFAULT '', bank TEXT DEFAULT '', vat_rate REAL DEFAULT 0, kontrolisi_email TEXT DEFAULT '')`);
  db.exec(`CREATE TABLE properties (id INTEGER PRIMARY KEY, owner_id INTEGER)`);
  db.exec(`CREATE TABLE rent_invoices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    invoice_number TEXT UNIQUE,
    type TEXT DEFAULT 'invoice',
    related_invoice_id INTEGER REFERENCES rent_invoices(id),
    property_id INTEGER,
    total REAL
  )`);
  db.exec(`ALTER TABLE rent_invoices ADD COLUMN product TEXT DEFAULT 'наем'`);
  db.exec(`ALTER TABLE rent_invoices ADD COLUMN issuer_owner_id INTEGER`);
  db.exec(`CREATE INDEX idx_ri_property ON rent_invoices(property_id)`);
  db.prepare(`INSERT INTO settings (key,value) VALUES ('issuer', ?)`).run(JSON.stringify({ name: 'Агенция Тест ООД', eik: '200000001', vat_rate: 20 }));
  return db;
}

describe('relaxInvoiceNumberUnique', () => {
  it('маха UNIQUE от номера, пази редовете и индексите', () => {
    const db = makeDb();
    db.prepare(`INSERT INTO rent_invoices (invoice_number, property_id, total) VALUES ('0000000001', 1, 100), ('0000000002', 2, 200)`).run();
    expect(supportsOwnerNumbering(db)).toBe(false);

    expect(relaxInvoiceNumberUnique(db)).toBe(true);

    expect(supportsOwnerNumbering(db)).toBe(true);
    expect(db.prepare('SELECT COUNT(*) n FROM rent_invoices').get().n).toBe(2);
    const names = db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='rent_invoices'").all().map(r => r.name);
    expect(names).toContain('idx_ri_property');
    expect(names).toContain('ux_rent_invoices_issuer_number');
    // новите редове продължават автоинкремента
    const r = db.prepare(`INSERT INTO rent_invoices (invoice_number) VALUES ('0000000003')`).run();
    expect(r.lastInsertRowid).toBe(3);
  });

  it('еднакъв номер при различни издатели — да; при един издател — не', () => {
    const db = makeDb();
    relaxInvoiceNumberUnique(db);
    const ins = db.prepare('INSERT INTO rent_invoices (invoice_number, issuer_owner_id) VALUES (?, ?)');
    ins.run('0000000001', null);
    ins.run('0000000001', 5);
    ins.run('0000000001', 6);
    expect(() => ins.run('0000000001', 5)).toThrow(/UNIQUE/);
    expect(() => ins.run('0000000001', null)).toThrow(/UNIQUE/);
  });

  it('втори път не пресъздава таблицата', () => {
    const db = makeDb();
    expect(relaxInvoiceNumberUnique(db)).toBe(true);
    expect(relaxInvoiceNumberUnique(db)).toBe(false);
  });
});

describe('издател по имот и по документ', () => {
  it('собственик с включено издаване издава; без — организацията', () => {
    const db = makeDb();
    db.prepare(`INSERT INTO owners (id, name, egn_eik, issues_invoices, vat_rate) VALUES (5, 'Собственик Едно ЕООД', '200000005', 1, 20), (6, 'Иван Тестов', '0000000000', 0, 0)`).run();
    db.prepare('INSERT INTO properties (id, owner_id) VALUES (1, 5), (2, 6), (3, NULL)').run();

    const a = issuerForProperty(db, 1);
    expect(a.ownerId).toBe(5);
    expect(a.issuer.name).toBe('Собственик Едно ЕООД');
    expect(a.issuer.eik).toBe('200000005');
    expect(a.issuer.vat_rate).toBe(20);

    expect(issuerForProperty(db, 2).ownerId).toBe(null);
    expect(issuerForProperty(db, 2).issuer.name).toBe('Агенция Тест ООД');
    expect(issuerForProperty(db, 3).ownerId).toBe(null);
    expect(issuerForProperty(db, null).ownerId).toBe(null);
  });

  it('издаден документ пази издателя си, дори собственикът да спре да издава', () => {
    const db = makeDb();
    db.prepare(`INSERT INTO owners (id, name, egn_eik, issues_invoices) VALUES (5, 'Собственик Едно ЕООД', '200000005', 0)`).run();
    expect(issuerForInvoice(db, { issuer_owner_id: 5 }).issuer.name).toBe('Собственик Едно ЕООД');
    expect(issuerForInvoice(db, { issuer_owner_id: null }).issuer.name).toBe('Агенция Тест ООД');
    expect(() => issuerForInvoice(db, { issuer_owner_id: 99, invoice_number: '0000000001' })).toThrow(/липсва/);
  });
});

describe('номерация по собственик', () => {
  it('всеки собственик има своя серия; организацията — своите', () => {
    const db = makeDb();
    db.prepare(`INSERT INTO settings (key,value) VALUES ('invoice_counter_rent', '41')`).run();
    expect(nextDocNumber(db, { ownerId: 5 })).toBe('0000000001');
    expect(nextDocNumber(db, { ownerId: 5 })).toBe('0000000002');
    expect(nextDocNumber(db, { ownerId: 6 })).toBe('0000000001');
    expect(nextDocNumber(db, { rent: true })).toBe('0000000042');
    expect(peekOwnerNumber(db, 5)).toEqual({ last: 2, next_number: '0000000003' });
  });

  it('продължава серия, започната другаде, но не дублира издаден номер', () => {
    const db = makeDb();
    relaxInvoiceNumberUnique(db);
    expect(setOwnerCounter(db, 5, 456).next_number).toBe('0000000457');
    expect(nextDocNumber(db, { ownerId: 5 })).toBe('0000000457');
    db.prepare(`INSERT INTO rent_invoices (invoice_number, issuer_owner_id) VALUES ('0000000457', 5)`).run();
    expect(() => setOwnerCounter(db, 5, 456)).toThrow(/вече е издаден/);
    expect(() => setOwnerCounter(db, 5, -1)).toThrow();
    expect(() => setOwnerCounter(db, 5, 1.5)).toThrow();
  });
});
