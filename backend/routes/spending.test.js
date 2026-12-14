// /api/personal/spending — месецът от базата, бележките за плащанията, правилата за търговеца.
const Database = require('better-sqlite3');
const express = require('express');
const http = require('http');
const { runTenantMigrations } = require('../db/migrations');
const makeRouter = require('./spending');

let db, server, base, user, ids;
const IB_P = 'BG00TEST00000000000001', IB_B = 'BG00TEST00000000000002';

beforeEach(async () => {
  user = { role: 'admin', organization_id: 1 };
  db = new Database(':memory:');
  const log = console.log; console.log = () => {};
  try { runTenantMigrations(db); } finally { console.log = log; }
  const ses = db.prepare(`INSERT INTO import_sessions (filename, tx_count, account_iban, account_scope, account_currency,
      opening_balance, closing_balance, period_from, period_to, month_from, month_to)
      VALUES (?, 0, ?, ?, 'EUR', ?, ?, '2026-11-01', '2026-11-30', '2026-11', '2026-11')`);
  const sp = ses.run('p.pdf', IB_P, 'personal', 1000, 10686.5).lastInsertRowid;
  const sb = ses.run('b.pdf', IB_B, 'business', 0, 4000).lastInsertRowid;
  const tx = db.prepare(`INSERT INTO transactions (session_id, дата, operation, сума, currency, контрагент, основание, месец, категория, scope)
      VALUES (?, ?, ?, ?, 'EUR', ?, ?, '2026-11', ?, ?)`);
  ids = {
    salary: tx.run(sp, '2026-11-05', 'Кт', 15000, 'РАБОТОДАТЕЛ ООД', 'ЗАПЛАТА', 'заплата', 'personal').lastInsertRowid,
    gold: tx.run(sp, '2026-11-06', 'Дт', 50, 'Top Gold', 'Транзакции с Карти.;ПОС плащане 50.00 EUR T0000002 Top Gold Sofia 4000***0000', 'разход_друг', 'personal').lastInsertRowid,
    maria: tx.run(sp, '2026-11-05', 'Дт', 21.5, '', 'Транзакции с Карти.;ПОС плащане 21.50 EUR T0000010 MARIA PETROVA IVANOVA SOFIYA 4000***0000', 'разход_друг', 'personal').lastInsertRowid,
    maria2: tx.run(sp, '2026-11-20', 'Дт', 18.5, '', 'Транзакции с Карти.;ПОС плащане 18.50 EUR T0000010 MARIA PETROVA IVANOVA SOFIYA 4000***0000', 'разход_друг', 'personal').lastInsertRowid,
    toCo: tx.run(sp, '2026-11-10', 'Дт', 4000, 'СКАЙ КЕПИТЪЛ ООД', 'ЗАЕМ', 'заем_sky', 'personal').lastInsertRowid,
    inCo: tx.run(sb, '2026-11-11', 'Кт', 4000, 'СОБСТВЕНИК', 'ЗАЕМ', 'equity_inject', 'business').lastInsertRowid,
    october: tx.run(sp, '2026-10-30', 'Дт', 50, '', 'ПОС плащане 50.00 EUR T0000005 LIDL BALGARIYA EOOD', 'разход_друг', 'personal').lastInsertRowid,
  };
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.user = user; next(); });
  app.use('/api/personal/spending', makeRouter(db));
  server = http.createServer(app);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}/api/personal/spending`;
});
afterEach(async () => { await new Promise(r => server.close(r)); db.close(); });

const call = async (method, path, body) => {
  const r = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json() };
};
const group = (d, g) => d.излезли.видове.flatMap(k => k.групи).find(x => x.ключ === g);

describe('/api/personal/spending', () => {
  it('ноември: само движенията на месеца, преводът към фирмата не е разход', async () => {
    const { status, body } = await call('GET', '?month=2026-11');
    expect(status).toBe(200);
    expect(body.влезли.общо).toBe(15000);
    expect(body.излезли.общо).toBe(50 + 21.5 + 18.5);
    expect(body.вътрешни.брой).toBe(2);
    expect(group(body, 'злато').общо).toBe(50);
    expect(body.без_група).toEqual({ брой: 2, общо: 40 });
    expect(body.месеци).toEqual(['2026-11', '2026-10']);
    expect(body.сметки).toHaveLength(2);
  });

  it('бележка и група за няколко плащания наведнъж; празно — трие', async () => {
    let r = await call('PUT', '/tags', { ids: [ids.maria, ids.maria2], група: 'козметика', бележка: 'фризьор' });
    expect(r.body).toEqual({ ok: true, брой: 2 });
    let d = (await call('GET', '?month=2026-11')).body;
    const maria = group(d, 'козметика').търговци[0];
    expect(maria.общо).toBe(40);
    expect(maria.редове.every(x => x.бележка === 'фризьор' && x.източник === 'ръчно')).toBe(true);
    // само бележка — групата остава
    await call('PUT', '/tags', { ids: [ids.maria], бележка: 'подстригване' });
    d = (await call('GET', '?month=2026-11')).body;
    expect(group(d, 'козметика').търговци[0].редове.map(x => x.бележка).sort()).toEqual(['подстригване', 'фризьор']);
    await call('PUT', '/tags', { ids: [ids.maria, ids.maria2], група: null, бележка: '' });
    expect(db.prepare('SELECT COUNT(*) c FROM spend_tags').get().c).toBe(0);
  });

  it('правило „винаги“ за търговеца — и изтриване', async () => {
    const r = await call('POST', '/rules', { ключ: 'MARIA PETROVA', име: 'MARIA PETROVA IVANOVA', група: 'козметика' });
    expect(r.body.група).toBe('козметика');
    let d = (await call('GET', '?month=2026-11')).body;
    expect(group(d, 'козметика').брой).toBe(2);
    expect(d.без_група.брой).toBe(0);
    await call('DELETE', `/rules/${r.body.id}`);
    d = (await call('GET', '?month=2026-11')).body;
    expect(d.без_група.брой).toBe(2);
  });

  it('грешки: непозната група, несъществуващо движение, лош месец; наемател — забранено', async () => {
    expect((await call('PUT', '/tags', { ids: [ids.gold], група: 'яхти' })).status).toBe(400);
    expect((await call('PUT', '/tags', { ids: [999999], бележка: 'х' })).status).toBe(404);
    expect((await call('GET', '?month=2026-13')).status).toBe(400);
    expect((await call('POST', '/rules', { ключ: 'X', група: 'яхти' })).status).toBe(400);
    expect((await call('DELETE', '/rules/12345')).status).toBe(404);
    user = { role: 'tenant', organization_id: 1 };
    expect((await call('GET', '?month=2026-11')).status).toBe(403);
  });

  it('счетоводните категории не се пипат', async () => {
    await call('PUT', '/tags', { ids: [ids.gold], група: 'злато', бележка: 'кюлче 1 г' });
    expect(db.prepare('SELECT категория FROM transactions WHERE id=?').get(ids.gold).категория).toBe('разход_друг');
  });
});
