// Получателят на автоматичната фактура за интернет. Казусът: фактурата
// излизаше само с малкото име от портала, а договорът имаше трите имена,
// адреса и ЕГН-то. Имената са измислени.
const Database = require('better-sqlite3');
const { internetRecipient } = require('./internetInvoiceRecipient');

let db;
beforeEach(() => {
  db = new Database(':memory:');
  db.exec(`
    CREATE TABLE properties (id INTEGER PRIMARY KEY, адрес TEXT, наемател TEXT, invoice_recipient TEXT);
    CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE contracts (
      id INTEGER PRIMARY KEY, property_id INTEGER, status TEXT, kind TEXT,
      tenant_name TEXT, tenant_egn TEXT, tenant_address TEXT, tenant_mol TEXT, tenant_user_id INTEGER
    );
    INSERT INTO properties VALUES (1, 'Блок 1, ап.10 (чужд имот — само интернет)', '', NULL);
    INSERT INTO users VALUES (7, 'Петър');
    INSERT INTO users VALUES (8, 'Иван');
  `);
});
afterEach(() => db.close());

const addContract = (over) => db.prepare(`
  INSERT INTO contracts (property_id, status, kind, tenant_name, tenant_egn, tenant_address, tenant_mol, tenant_user_id)
  VALUES (@property_id, @status, @kind, @tenant_name, @tenant_egn, @tenant_address, @tenant_mol, @tenant_user_id)
`).run({ property_id: 1, status: 'active', kind: 'интернет', tenant_name: 'PETAR IVANOV PETROV', tenant_egn: '8001010000',
  tenant_address: 'София, ул. Тестова 1', tenant_mol: null, tenant_user_id: 7, ...over });

describe('internetRecipient', () => {
  it('взима трите имена, адреса и ЕГН от договора, а не малкото име от портала', () => {
    addContract({});
    expect(internetRecipient(db, { property_id: 1, user_id: 7 })).toEqual({
      tenant_name: 'PETAR IVANOV PETROV', name: 'PETAR IVANOV PETROV',
      address: 'София, ул. Тестова 1', eik: '8001010000', mol: '',
    });
  });

  it('„👤 Получател" на имота има превес, празните му полета се допълват от договора', () => {
    addContract({});
    db.prepare(`UPDATE properties SET invoice_recipient=? WHERE id=1`).run(JSON.stringify({ name: 'Тест ЕООД', eik: '200000001', mol: 'Петър Петров', address: '' }));
    expect(internetRecipient(db, { property_id: 1, user_id: 7 })).toMatchObject({
      name: 'Тест ЕООД', eik: '200000001', mol: 'Петър Петров', address: 'София, ул. Тестова 1',
    });
  });

  it('без договор — името от портала, както досега', () => {
    expect(internetRecipient(db, { property_id: 1, user_id: 7 })).toMatchObject({ name: 'Петър', address: '', eik: '' });
  });

  it('договор, вързан с ДРУГ акаунт, не се ползва (съквартирант купува интернет)', () => {
    addContract({ kind: 'наем', tenant_user_id: 8, tenant_name: 'IVAN GEORGIEV' });
    expect(internetRecipient(db, { property_id: 1, user_id: 7 })).toMatchObject({ name: 'Петър' });
  });

  it('договор без портал-акаунт се ползва', () => {
    addContract({ tenant_user_id: null });
    expect(internetRecipient(db, { property_id: 1, user_id: 7 })).toMatchObject({ name: 'PETAR IVANOV PETROV' });
  });

  it('предпочита договора на самия купувач пред чужд невързан', () => {
    addContract({ kind: 'наем', tenant_user_id: null, tenant_name: 'НЯКОЙ ДРУГ' });
    addContract({ kind: 'наем', tenant_user_id: 7 });
    expect(internetRecipient(db, { property_id: 1, user_id: 7 })).toMatchObject({ name: 'PETAR IVANOV PETROV' });
  });

  it('прекратен договор не се ползва', () => {
    addContract({ status: 'terminated' });
    expect(internetRecipient(db, { property_id: 1, user_id: 7 })).toMatchObject({ name: 'Петър' });
  });
});
