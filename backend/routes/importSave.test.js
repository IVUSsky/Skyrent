// POST /api/import/save — дубликати по вальор и една сесия на сметка.
//
// Повод (13.12.2026): един xlsx внесе втори път 72 движения, които вече бяха
// от PDF-а — xlsx дава „Дата и час", PDF-ът вальора, а картовите плащания се
// разминават с 1–4 дни. И: при два файла наведнъж (лична + фирмена сметка)
// всичко отиваше в сесията на първата сметка.
const Database = require('better-sqlite3');
const express = require('express');
const http = require('http');
const { runTenantMigrations } = require('../db/migrations');
const makeRouter = require('./import');

let db, server, base;
beforeEach(async () => {
  db = new Database(':memory:');
  const log = console.log;
  console.log = () => {};
  try { runTenantMigrations(db); } finally { console.log = log; }
  const app = express();
  app.use(express.json());
  app.use('/api/import', makeRouter(db));
  server = http.createServer(app);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
afterEach(async () => {
  await new Promise(r => server.close(r));
  db.close();
});

const save = (body) => fetch(`${base}/api/import/save`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
}).then(r => r.json());
const card = (o) => ({ operation: 'Дт', сума: 80, currency: 'EUR', контрагент: 'IKEA', основание: 'ПОС плащане',
  категория: 'разход_друг', месец: '2026-11', scope: 'business', ...o });

describe('дубликат по вальор', () => {
  it('PDF ред (вальор) после xlsx ред (дата и час + вальор) → вторият се пропуска', async () => {
    const a = await save({ filename: 'statement.pdf', transactions: [card({ дата: '2026-11-19' })] });
    expect(a).toMatchObject({ ok: true, saved: 1, skipped: 0 });
    const b = await save({ filename: 'move.xlsx', transactions: [card({ дата: '2026-11-17', вальор: '2026-11-19' })] });
    expect(b).toMatchObject({ ok: true, saved: 0, skipped: 1 });
  });

  it('обратният ред: първо xlsx, после PDF', async () => {
    await save({ filename: 'move.xlsx', transactions: [card({ дата: '2026-11-17', вальор: '2026-11-19' })] });
    expect(db.prepare('SELECT вальор FROM transactions').get().вальор).toBe('2026-11-19');
    const b = await save({ filename: 'statement.pdf', transactions: [card({ дата: '2026-11-19' })] });
    expect(b).toMatchObject({ saved: 0, skipped: 1 });
  });

  it('друга дата без вальор → ново плащане', async () => {
    await save({ filename: 'a.pdf', transactions: [card({ дата: '2026-11-19' })] });
    const b = await save({ filename: 'b.pdf', transactions: [card({ дата: '2026-11-25' })] });
    expect(b).toMatchObject({ saved: 1, skipped: 0 });
  });
});

describe('една сесия на сметка', () => {
  it('два файла от различни сметки → две сесии с правилните салда и период', async () => {
    const r = await save({
      filename: 'lichna.xlsx, firma.pdf',
      transactions: [
        card({ дата: '2026-11-03', account_iban: 'BG34LICHNA', scope: 'personal', категория: 'храна' }),
        card({ дата: '2026-11-04', account_iban: 'BG75FIRMA', контрагент: 'ЧЕЗ' }),
        card({ дата: '2026-11-05', account_iban: 'BG75FIRMA', контрагент: 'Софийска вода' }),
      ],
      account: { iban: 'BG34LICHNA', scope: 'personal' },
      accounts: [
        { iban: 'BG34LICHNA', scope: 'personal', filename: 'lichna.xlsx' },
        { iban: 'BG75FIRMA', scope: 'business', closingBalance: 21910.85, currency: 'EUR',
          periodFrom: '2026-10-01', periodTo: '2026-11-15', filename: 'firma.pdf' },
      ],
    });
    expect(r.ok).toBe(true);
    expect(r.session_ids).toHaveLength(2);
    const sessions = db.prepare('SELECT * FROM import_sessions ORDER BY id').all();
    expect(sessions.map(s => [s.account_iban, s.filename, s.tx_count])).toEqual([
      ['BG34LICHNA', 'lichna.xlsx', 1],
      ['BG75FIRMA', 'firma.pdf', 2],
    ]);
    expect(sessions[1]).toMatchObject({ closing_balance: 21910.85, period_from: '2026-10-01', period_to: '2026-11-15' });
    expect(sessions[0].closing_balance).toBeNull();
    const firmTx = db.prepare('SELECT COUNT(*) c FROM transactions WHERE session_id=?').get(sessions[1].id).c;
    expect(firmTx).toBe(2);
  });

  it('един файл без account_iban по редовете → както досега, една сесия', async () => {
    const r = await save({ filename: 'x.pdf', transactions: [card({ дата: '2026-11-03' })],
      account: { iban: 'BG75FIRMA', scope: 'business', closingBalance: 100, periodTo: '2026-11-15' } });
    expect(r.session_ids).toHaveLength(1);
    expect(db.prepare('SELECT account_iban, closing_balance, period_to FROM import_sessions').get())
      .toEqual({ account_iban: 'BG75FIRMA', closing_balance: 100, period_to: '2026-11-15' });
  });
});
