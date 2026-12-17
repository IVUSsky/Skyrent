const fs = require('fs');
const os = require('os');
const path = require('path');

// Фалшив handle: колкото backupCron ползва — orgId, _sqlDb.export(), settings.
function fakeDb(orgId, content) {
  return {
    orgId,
    _sqlDb: { export: () => Buffer.from(content) },
    prepare: () => ({ get: () => ({ value: JSON.stringify({ name: 'Тестова Фирма ООД' }) }) }),
  };
}

describe('backupCron — копия по организации', () => {
  let tmp, prevPath, prevKey, prevFetch, sent;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skyrent-backup-'));
    prevPath = process.env.DB_PATH;
    prevKey = process.env.RESEND_API_KEY;
    prevFetch = global.fetch;
    process.env.DB_PATH = path.join(tmp, 'portfolio.db');
    process.env.RESEND_API_KEY = 'test-key';
    sent = [];
    global.fetch = async (url, init) => { sent.push(JSON.parse(init.body)); return { ok: true }; };
  });

  afterEach(() => {
    if (prevPath === undefined) delete process.env.DB_PATH; else process.env.DB_PATH = prevPath;
    if (prevKey === undefined) delete process.env.RESEND_API_KEY; else process.env.RESEND_API_KEY = prevKey;
    global.fetch = prevFetch;
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('копира всяка организация в нейна папка, а control.db — в корена', async () => {
    const { runAllBackups } = require('./backupCron');
    const dbs = { 1: fakeDb(1, 'ORG-ONE'), 2: fakeDb(2, 'ORG-TWO'), 7: fakeDb(7, 'ORG-SEVEN') };
    const controlDb = {
      orgId: undefined,
      _sqlDb: { export: () => Buffer.from('CONTROL') },
      prepare: () => ({ all: () => [{ id: 1 }, { id: 2 }, { id: 7 }] }),
    };

    const res = await runAllBackups({ controlDb, getOrgDb: (id) => dbs[id] });

    const date = new Date().toISOString().slice(0, 10);
    const root = path.join(tmp, 'backups');
    expect(fs.readFileSync(path.join(root, `skyrent_${date}.db`), 'utf8')).toBe('ORG-ONE');
    expect(fs.readFileSync(path.join(root, `control_${date}.db`), 'utf8')).toBe('CONTROL');
    expect(fs.readFileSync(path.join(root, 'orgs', '2', `skyrent_${date}.db`), 'utf8')).toBe('ORG-TWO');
    expect(fs.readFileSync(path.join(root, 'orgs', '7', `skyrent_${date}.db`), 'utf8')).toBe('ORG-SEVEN');
    expect(res.map(r => r.org_id)).toEqual([1, 2, 7]);
  });

  it('по имейл отиват само org 1 и control.db — никога чужда база', async () => {
    const { runAllBackups } = require('./backupCron');
    const dbs = { 1: fakeDb(1, 'ORG-ONE'), 2: fakeDb(2, 'ORG-TWO') };
    const controlDb = {
      _sqlDb: { export: () => Buffer.from('CONTROL') },
      prepare: () => ({ all: () => [{ id: 1 }, { id: 2 }] }),
    };

    const res = await runAllBackups({ controlDb, getOrgDb: (id) => dbs[id] });

    expect(sent).toHaveLength(1);
    const names = sent[0].attachments.map(a => a.filename);
    expect(names.some(n => n.startsWith('skyrent_'))).toBe(true);
    expect(names.some(n => n.startsWith('control_'))).toBe(true);
    const bodies = sent[0].attachments.map(a => Buffer.from(a.content, 'base64').toString());
    expect(bodies).not.toContain('ORG-TWO');
    expect(res.find(r => r.org_id === 2).email.sent).toBe(false);
  });

  it('ръчно копие от друга организация не се праща по имейл', async () => {
    const { runBackup } = require('./backupCron');
    const r = await runBackup(fakeDb(5, 'ORG-FIVE'));
    expect(r.org_id).toBe(5);
    expect(r.email.sent).toBe(false);
    expect(sent).toHaveLength(0);
    expect(r.file).toContain(path.join('backups', 'orgs', '5'));
  });

  it('грешка в една организация не спира другите', async () => {
    const { runAllBackups } = require('./backupCron');
    const controlDb = {
      _sqlDb: { export: () => Buffer.from('CONTROL') },
      prepare: () => ({ all: () => [{ id: 1 }, { id: 3 }, { id: 4 }] }),
    };
    const getOrgDb = (id) => {
      if (id === 3) throw new Error('повредена база');
      return fakeDb(id, 'ORG-' + id);
    };
    const res = await runAllBackups({ controlDb, getOrgDb });
    expect(res.find(r => r.org_id === 3).error).toMatch('повредена');
    expect(res.find(r => r.org_id === 4).bytes).toBeGreaterThan(0);
  });

  it('старите копия се трият само по своята представка', () => {
    const { pruneOldBackups } = require('./backupCron');
    const dir = path.join(tmp, 'p');
    fs.mkdirSync(dir);
    const old = Date.now() / 1000 - 30 * 24 * 3600;
    for (const n of ['skyrent_2020-01-01.db', 'control_2020-01-01.db', 'other.db']) {
      fs.writeFileSync(path.join(dir, n), 'x');
      fs.utimesSync(path.join(dir, n), old, old);
    }
    expect(pruneOldBackups(dir)).toBe(1);
    expect(fs.existsSync(path.join(dir, 'control_2020-01-01.db'))).toBe(true);
    expect(pruneOldBackups(dir, 'control_')).toBe(1);
    expect(fs.existsSync(path.join(dir, 'other.db'))).toBe(true);
  });
});
