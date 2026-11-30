// Порталът на наемателя в режим Smart Life: показва, не управлява; приема
// акаунта за споделяне. Без мрежа — ключовете на Tuya нарочно липсват.
const Database = require('better-sqlite3');
const express = require('express');
const http = require('http');

let db, server, base, savedEnv;

beforeEach(async () => {
  savedEnv = { id: process.env.TUYA_ACCESS_ID, secret: process.env.TUYA_ACCESS_SECRET };
  delete process.env.TUYA_ACCESS_ID; delete process.env.TUYA_ACCESS_SECRET;
  db = new Database(':memory:');
  db.exec(`
    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE properties (id INTEGER PRIMARY KEY, адрес TEXT, тип TEXT);
    CREATE TABLE contracts (id INTEGER PRIMARY KEY, property_id INTEGER, status TEXT, tenant_name TEXT,
      tenant_phone TEXT, tenant_email TEXT, tenant_user_id INTEGER, created_at TEXT,
      smartlife_account TEXT, smartlife_shared_at TEXT, smartlife_unshared_at TEXT);
    CREATE TABLE smart_devices (id INTEGER PRIMARY KEY, property_id INTEGER, name TEXT, type TEXT, enabled INTEGER,
      tenant_control INTEGER, tenant_control_risky INTEGER, tuya_device_id TEXT, ir_remote_id TEXT);
    INSERT INTO properties VALUES (1, 'ап. А', 'апартамент');
    INSERT INTO contracts (id, property_id, status, tenant_user_id, created_at) VALUES (10, 1, 'active', 7, '2026-11-01');
    INSERT INTO smart_devices VALUES (1, 1, 'Щори хол', 'curtain', 1, 1, 0, 't1', NULL),
      (2, 1, 'Сензор теч', 'sensor', 1, 0, 0, 't2', NULL);
  `);
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.user = { id: 7, role: 'tenant' }; next(); });
  app.use('/api/tenant', require('./tenant')(db));
  server = http.createServer(app);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});

afterEach(async () => {
  await new Promise(r => server.close(r));
  db.close();
  if (savedEnv.id) process.env.TUYA_ACCESS_ID = savedEnv.id;
  if (savedEnv.secret) process.env.TUYA_ACCESS_SECRET = savedEnv.secret;
});

const post = (p, body) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

test('уредите се показват, но бутони няма — управлението е в Smart Life', async () => {
  const j = await (await fetch(`${base}/api/tenant/apartment`)).json();
  expect(j.control_via).toBe('smartlife');
  const curtain = j.devices.find(d => d.name === 'Щори хол');
  expect(curtain).toMatchObject({ controllable: false, via_app: true });
  expect(j.devices.find(d => d.name === 'Сензор теч').via_app).toBe(false);
  expect(j.smartlife).toEqual({ account: null, shared: false });
});

test('команда от портала → 409 с обяснение', async () => {
  const r = await post('/api/tenant/apartment/devices/1/control', { on: true });
  expect(r.status).toBe(409);
  expect((await r.json()).control_via).toBe('smartlife');
});

test('наемателят записва акаунта си; невалиден — отказ', async () => {
  expect((await post('/api/tenant/apartment/smartlife', { account: 'не е имейл' })).status).toBe(400);
  const r = await post('/api/tenant/apartment/smartlife', { account: 'Tenant@Example.com' });
  expect(r.status).toBe(200);
  expect(db.prepare('SELECT smartlife_account FROM contracts WHERE id=10').get().smartlife_account).toBe('tenant@example.com');
});

test('режим „app" връща старото управление', async () => {
  db.prepare("INSERT INTO settings VALUES ('smart_tenant_control', 'app')").run();
  const j = await (await fetch(`${base}/api/tenant/apartment`)).json();
  expect(j.control_via).toBe('app');
  expect(j.devices.find(d => d.name === 'Щори хол').controllable).toBe(true);
  expect(j.smartlife).toBeNull();
});
