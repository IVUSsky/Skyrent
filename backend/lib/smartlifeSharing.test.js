// Управлението през Smart Life: кой какво трябва да получи и кога да се махне.
// Повод (30.11.2026): безплатният план на Tuya дава 5 управляеми уреда на проект.
const Database = require('better-sqlite3');
const s = require('./smartlifeSharing');

let db;
beforeEach(() => {
  db = new Database(':memory:');
  db.exec(`
    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE properties (id INTEGER PRIMARY KEY, адрес TEXT);
    CREATE TABLE contracts (id INTEGER PRIMARY KEY, property_id INTEGER, status TEXT, tenant_name TEXT,
      tenant_phone TEXT, tenant_email TEXT, tenant_user_id INTEGER, created_at TEXT,
      smartlife_account TEXT, smartlife_shared_at TEXT, smartlife_unshared_at TEXT);
    CREATE TABLE smart_devices (id INTEGER PRIMARY KEY, property_id INTEGER, name TEXT, type TEXT, enabled INTEGER,
      tenant_control INTEGER, tenant_control_risky INTEGER, tuya_device_id TEXT);
    INSERT INTO properties VALUES (1, 'ап. А'), (2, 'ап. Б'), (3, 'ап. В');
    -- ап. А: щори за наемателя, бушон с двете отметки, сензор само за четене
    INSERT INTO smart_devices VALUES (1, 1, 'Щори хол', 'curtain', 1, 1, 0, 't1'),
      (2, 1, 'Бушон', 'breaker', 1, 1, 1, 't2'), (3, 1, 'Сензор теч', 'sensor', 1, 0, 0, 't3');
    -- ап. Б: само сензор → няма какво да се споделя
    INSERT INTO smart_devices VALUES (4, 2, 'Сензор', 'sensor', 1, 0, 0, 't4');
    INSERT INTO contracts (id, property_id, status, tenant_name, tenant_email) VALUES
      (10, 1, 'active', 'Наемател А', 'a@example.com'),
      (11, 2, 'active', 'Наемател Б', NULL),
      (12, 3, 'terminated', 'Бивш', NULL);
  `);
});
afterEach(() => db.close());

describe('режим', () => {
  it('по подразбиране — Smart Life', () => {
    expect(s.controlVia(db)).toBe('smartlife');
  });
  it('може да се върне към управление през портала', () => {
    s.setControlVia(db, 'app');
    expect(s.controlVia(db)).toBe('app');
    expect(() => s.setControlVia(db, 'нещо')).toThrow();
  });
});

describe('акаунт в Smart Life', () => {
  it('приема имейл и телефон, отказва друго', () => {
    expect(s.normalizeAccount(' Ivan@Example.COM ')).toBe('ivan@example.com');
    expect(s.normalizeAccount('+359 88 123 4567')).toBe('+359881234567');
    expect(s.normalizeAccount('иван')).toBeUndefined();
    expect(s.normalizeAccount('')).toBeNull();
  });
  it('сменен акаунт → споделянето трябва да се направи наново', () => {
    s.setAccount(db, 10, 'a@example.com');
    s.markSharing(db, 10, 'shared');
    expect(s.sharingTasks(db).find(t => t.contract_id === 10)).toBeUndefined();
    const r = s.setAccount(db, 10, 'new@example.com');
    expect(r.changed).toBe(true);
    expect(s.sharingTasks(db).find(t => t.contract_id === 10)).toMatchObject({ kind: 'share', account: 'new@example.com' });
  });
  it('същият акаунт не нулира споделеното', () => {
    s.setAccount(db, 10, 'a@example.com');
    s.markSharing(db, 10, 'shared');
    expect(s.setAccount(db, 10, 'A@example.com').changed).toBe(false);
    expect(s.sharingTasks(db)).toHaveLength(0);
  });
});

describe('какво има да се прави', () => {
  it('активен договор с уреди за наемателя → „сподели" с точните уреди', () => {
    const tasks = s.sharingTasks(db);
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({ kind: 'share', contract_id: 10, address: 'ап. А', contact: 'a@example.com', account: null });
    expect(tasks[0].devices.map(d => d.name)).toEqual(['Щори хол', 'Бушон']);
    expect(tasks[0].devices[1].risk).toMatch(/рутера/);
  });
  it('имот само със сензори → нищо за споделяне', () => {
    expect(s.sharingTasks(db).some(t => t.contract_id === 11)).toBe(false);
  });
  it('прекратен договор със споделяне → „махни"; после изчезва', () => {
    s.markSharing(db, 10, 'shared');
    db.prepare("UPDATE contracts SET status='terminated' WHERE id=10").run();
    expect(s.sharingTasks(db)).toEqual([expect.objectContaining({ kind: 'unshare', contract_id: 10 })]);
    s.markSharing(db, 10, 'unshared');
    expect(s.sharingTasks(db)).toHaveLength(0);
  });
  it('прекратен договор, който никога не е споделян → нищо', () => {
    expect(s.sharingTasks(db).some(t => t.contract_id === 12)).toBe(false);
  });
  it('невалидно действие и непознат договор', () => {
    expect(s.markSharing(db, 10, 'нещо').ok).toBe(false);
    expect(s.markSharing(db, 999, 'shared').status).toBe(404);
  });
});
