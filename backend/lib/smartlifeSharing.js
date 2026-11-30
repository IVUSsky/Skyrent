// Управлението на уредите от наемателя — през приложението Smart Life, не през Skyrent.
//
// Защо (30.11.2026): Skyrent управляваше уредите през Tuya Cloud API, а
// безплатният план там дава само 5 управляеми уреда на проект и ~26 000 заявки
// на месец, общи с други проекти. Ап. 4А и ап. 5 вече имат 8 уреда за
// управление; при изчерпан лимит наемателят оставаше без нищо. Споделянето в
// Smart Life е безплатно, без лимит на уреди и заявки и работи и когато Skyrent
// или API-то на Tuya са спрени. Skyrent остава за четене (консумация, теч)
// и води списъка кой с какво трябва да е споделен — и кога да се махне.
//
// Режимът е настройка (`smart_tenant_control`), за да е обратимо: 'app' връща
// старото управление през портала.

const { canTenantControl, riskNote } = require('./tenantDeviceAccess');

const MODES = new Set(['smartlife', 'app']);

function controlVia(db) {
  try {
    const row = db.prepare("SELECT value FROM settings WHERE key='smart_tenant_control'").get();
    const v = row && String(row.value || '').replace(/"/g, '').trim();
    return MODES.has(v) ? v : 'smartlife';
  } catch (_) { return 'smartlife'; }
}

function setControlVia(db, mode) {
  if (!MODES.has(mode)) throw new Error('Невалиден режим');
  db.prepare("INSERT INTO settings (key, value) VALUES ('smart_tenant_control', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
    .run(mode);
  return mode;
}

// Акаунтът в Smart Life е имейл или телефон — с него се споделя.
function normalizeAccount(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  if (s.length > 100) return undefined;
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) return s.toLowerCase();
  const digits = s.replace(/[\s()-]/g, '');
  if (/^\+?\d{7,15}$/.test(digits)) return digits;
  return undefined;   // нито имейл, нито телефон
}

// Уредите в имота, които наемателят трябва да получи в Smart Life — същите,
// които собственикът е отметнал „наемателят може" в „Смарт".
function devicesToShare(db, propertyId) {
  if (!propertyId) return [];
  return db.prepare('SELECT * FROM smart_devices WHERE property_id = ? AND enabled = 1 ORDER BY id').all(propertyId)
    .filter(canTenantControl)
    .map(d => ({ id: d.id, name: d.name, type: String(d.type || '').toLowerCase(), risk: riskNote(d) }));
}

// Какво има да прави собственикът в Smart Life:
//  • share   — активен договор, имотът има уреди за наемателя, още не е споделено;
//  • unshare — договорът е прекратен, а споделянето още стои.
function sharingTasks(db) {
  const tasks = [];
  const active = db.prepare(`
    SELECT c.id, c.property_id, c.tenant_name, c.tenant_phone, c.tenant_email,
           c.smartlife_account, c.smartlife_shared_at, p.адрес AS address
    FROM contracts c LEFT JOIN properties p ON p.id = c.property_id
    WHERE c.status = 'active' AND c.property_id IS NOT NULL AND c.smartlife_shared_at IS NULL
    ORDER BY c.property_id`).all();
  for (const c of active) {
    const devices = devicesToShare(db, c.property_id);
    if (!devices.length) continue;
    tasks.push({ kind: 'share', contract_id: c.id, property_id: c.property_id, address: c.address,
      tenant_name: c.tenant_name, account: c.smartlife_account || null,
      // подсказка, ако наемателят още не е написал акаунта си
      contact: c.tenant_email || c.tenant_phone || null, devices });
  }
  const ended = db.prepare(`
    SELECT c.id, c.property_id, c.tenant_name, c.smartlife_account, c.smartlife_shared_at, p.адрес AS address
    FROM contracts c LEFT JOIN properties p ON p.id = c.property_id
    WHERE c.status <> 'active' AND c.smartlife_shared_at IS NOT NULL AND c.smartlife_unshared_at IS NULL
    ORDER BY c.property_id`).all();
  for (const c of ended) {
    tasks.push({ kind: 'unshare', contract_id: c.id, property_id: c.property_id, address: c.address,
      tenant_name: c.tenant_name, account: c.smartlife_account || null, shared_at: c.smartlife_shared_at,
      devices: devicesToShare(db, c.property_id) });
  }
  return tasks;
}

// Отметка от собственика: 'shared' | 'unshared'.
function markSharing(db, contractId, action) {
  const c = db.prepare('SELECT id, status, smartlife_shared_at FROM contracts WHERE id = ?').get(contractId);
  if (!c) return { ok: false, status: 404, error: 'Договорът не е намерен' };
  if (action === 'shared') {
    db.prepare("UPDATE contracts SET smartlife_shared_at = datetime('now'), smartlife_unshared_at = NULL WHERE id = ?").run(contractId);
  } else if (action === 'unshared') {
    db.prepare("UPDATE contracts SET smartlife_unshared_at = datetime('now') WHERE id = ?").run(contractId);
  } else {
    return { ok: false, status: 400, error: 'Невалидно действие' };
  }
  return { ok: true };
}

// Акаунтът за споделяне — пише го наемателят в портала (или собственикът).
// Сменен акаунт = споделянето трябва да се направи наново.
function setAccount(db, contractId, raw) {
  const account = normalizeAccount(raw);
  if (account === undefined) return { ok: false, status: 400, error: 'invalid_account' };
  const c = db.prepare('SELECT smartlife_account FROM contracts WHERE id = ?').get(contractId);
  if (!c) return { ok: false, status: 404, error: 'Договорът не е намерен' };
  if ((c.smartlife_account || null) === account) return { ok: true, account, changed: false };
  db.prepare('UPDATE contracts SET smartlife_account = ?, smartlife_shared_at = NULL WHERE id = ?').run(account, contractId);
  return { ok: true, account, changed: true };
}

module.exports = { controlVia, setControlVia, normalizeAccount, devicesToShare, sharingTasks, markSharing, setAccount, MODES };
