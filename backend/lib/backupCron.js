// Дневни резервни копия на базите — всяка организация + control.db.
//
//   <DATA_DIR>/backups/skyrent_<дата>.db          — org 1 (както досега)
//   <DATA_DIR>/backups/control_<дата>.db          — организации и потребители
//   <DATA_DIR>/backups/orgs/<id>/skyrent_<дата>.db — всяка друга организация
//
// По имейл (Resend) отиват САМО org 1 и control.db — до собственика на
// платформата (BACKUP_EMAIL). Базата на друга организация никога не се праща
// по имейл: това са чужди данни, а получателят е Sky Capital.
// Тече при старт (след 30 сек.) и всеки ден в 03:00.

const fs   = require('fs');
const path = require('path');
const cron = require('node-cron');

const RETENTION_DAYS = 14;

function getIssuer(db) {
  const row = db.prepare("SELECT value FROM settings WHERE key='issuer'").get();
  if (!row) return {};
  try { return JSON.parse(row.value); } catch { return {}; }
}

function backupRoot() {
  const base = process.env.DB_PATH
    ? path.dirname(process.env.DB_PATH)
    : path.join(__dirname, '..', 'db');
  return path.join(base, 'backups');
}

// org 1 и control.db — в корена (старото място); останалите — в orgs/<id>/.
function getBackupDir(orgId) {
  const id = Number(orgId) || 1;
  const dir = id === 1 ? backupRoot() : path.join(backupRoot(), 'orgs', String(id));
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function writeFreshDbFile(db, target) {
  // _sqlDb.export() прави WAL checkpoint и чете файла (виж db/db.js).
  // Атомарно: temp + rename, за да не остане половин копие при срив.
  const data = db._sqlDb.export();
  const tmp = target + '.tmp';
  fs.writeFileSync(tmp, Buffer.from(data));
  fs.renameSync(tmp, target);
}

function pruneOldBackups(dir, prefix = 'skyrent_') {
  const cutoff = Date.now() - RETENTION_DAYS * 24 * 60 * 60 * 1000;
  let removed = 0;
  for (const name of fs.readdirSync(dir)) {
    if (!name.startsWith(prefix) || !name.endsWith('.db')) continue;
    const fp = path.join(dir, name);
    try {
      const st = fs.statSync(fp);
      if (st.isFile() && st.mtimeMs < cutoff) { fs.unlinkSync(fp); removed++; }
    } catch (_) {}
  }
  return removed;
}

async function emailBackup(db, files) {
  const apiKey = process.env.RESEND_API_KEY;
  const to     = process.env.BACKUP_EMAIL || process.env.ADMIN_EMAIL || 'ivollazarov@gmail.com';
  if (!apiKey) return { sent: false, reason: 'no_resend_key' };
  if (!to)     return { sent: false, reason: 'no_recipient' };

  const issuer    = getIssuer(db);
  const fromName  = issuer.name || 'Sky Capital';
  const fromEmail = process.env.RESEND_FROM_EMAIL || 'info@skycapital.pro';
  const rows = files.map(f => `<b>${f.filename}</b> — ${(f.buf.length / 1024 / 1024).toFixed(2)} MB`).join('<br>');

  const resp = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: `${fromName} <${fromEmail}>`,
      to:   [to],
      subject: `🗄️ Skyrent backup — ${files[0].filename}`,
      html: `<p>Автоматичен дневен backup на Skyrent.</p>
             <p>${rows}<br><b>Дата:</b> ${new Date().toLocaleString('bg-BG')}</p>
             <p>Запазени са и локално в <code>/data/backups/</code> (последните ${RETENTION_DAYS} дни).
                Базите на другите организации са само там (<code>backups/orgs/&lt;id&gt;/</code>) — не се пращат по имейл.</p>
             <p style="font-size:11px;color:#888">Възстановяване: спри backend-а, замени orgs/1.db (и при нужда control.db) с копието, пусни backend-а пак.</p>`,
      attachments: files.map(f => ({ filename: f.filename, content: f.buf.toString('base64') })),
    }),
  });
  if (!resp.ok) {
    const text = await resp.text().catch(() => '');
    return { sent: false, reason: `resend ${resp.status}: ${text.slice(0, 200)}` };
  }
  return { sent: true };
}

function today() { return new Date().toISOString().slice(0, 10); }

// Копие на базата на ЕДНА организация — тази на подадения handle
// (bound handle от getOrgDb или dbProxy в рамките на заявка).
// opts.extra — допълнителни файлове към имейла (само за org 1).
async function runBackup(db, opts = {}) {
  const orgId     = Number(db.orgId) || 1;
  const backupDir = getBackupDir(orgId);
  const filename  = `skyrent_${today()}.db`;
  const target    = path.join(backupDir, filename);

  writeFreshDbFile(db, target);
  const buf = fs.readFileSync(target);
  const removed = pruneOldBackups(backupDir);
  const mail = orgId === 1
    ? await emailBackup(db, [{ filename, buf }, ...(opts.extra || [])])
    : { sent: false, reason: 'само локално — базата на организацията не се праща по имейл' };

  console.log(`[backup] org ${orgId}: wrote ${target} (${buf.length} bytes), pruned ${removed} old, email ${mail.sent ? 'sent' : 'skipped: ' + mail.reason}`);
  return { org_id: orgId, file: target, bytes: buf.length, pruned: removed, email: mail };
}

// control.db — организациите и ВСИЧКИ потребители (вкл. наемателите в портала).
function backupControlDb(controlDb) {
  const dir = getBackupDir(1);
  const filename = `control_${today()}.db`;
  const target = path.join(dir, filename);
  writeFreshDbFile(controlDb, target);
  const buf = fs.readFileSync(target);
  pruneOldBackups(dir, 'control_');
  console.log(`[backup] control.db: wrote ${target} (${buf.length} bytes)`);
  return { filename, buf };
}

// Всички организации + control.db. Грешка в една организация не спира другите.
async function runAllBackups({ controlDb, getOrgDb }) {
  const results = [];
  let control = null;
  try { control = backupControlDb(controlDb); }
  catch (e) { console.error('[backup] control.db failed:', e.message); }

  let orgs = [{ id: 1 }];
  try { orgs = controlDb.prepare('SELECT id FROM organizations ORDER BY id').all(); }
  catch (e) { console.error('[backup] organizations list failed:', e.message); }

  for (const o of orgs) {
    try {
      const db = getOrgDb(o.id);
      const extra = (Number(o.id) === 1 && control) ? [control] : [];
      results.push(await runBackup(db, { extra }));
    } catch (e) {
      console.error(`[backup] org ${o.id} failed:`, e.message);
      results.push({ org_id: Number(o.id), error: e.message });
    }
  }
  return results;
}

function startBackupCron({ controlDb, getOrgDb }) {
  cron.schedule('0 3 * * *', async () => {
    try { await runAllBackups({ controlDb, getOrgDb }); }
    catch (e) { console.error('[backup cron] failed:', e.message); }
  });
  // Копие веднага след всеки deploy.
  setTimeout(async () => {
    try { await runAllBackups({ controlDb, getOrgDb }); }
    catch (e) { console.error('[backup boot] failed:', e.message); }
  }, 30 * 1000);
  console.log('backup cron registered (daily 03:00 + boot snapshot, all organizations)');
}

module.exports = { startBackupCron, runBackup, runAllBackups, getBackupDir, pruneOldBackups };
