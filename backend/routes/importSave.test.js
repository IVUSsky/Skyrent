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

// 13.12.2026: PDF 01.09–13.12 внесе втори път 250 движения, вече дошли от xlsx —
// PDF-ът дава деня на плащането, xlsx-ът деня на осчетоводяване (до 6 дни по-късно),
// и режат името на търговеца различно. Вальор нямаше в нито един от двата.
describe('същото движение от друг формат (PDF ↔ xlsx)', () => {
  const pos = (дата, ден, o = {}) => card({
    дата, контрагент: 'LIDL BALGARIYA EOOD SOFIYA', сума: 9.56, scope: 'personal',
    основание: `ПОС плащане 9.56 EUR V5411656 LIDL BALGARIYA EOOD SOFIYA 4260***6423 ${ден}.12.2026 Курс:1.000000`, ...o });
  const posXlsx = (дата, ден, o = {}) => pos(дата, ден, { контрагент: 'LIDL BALGARIYA EOOD',
    основание: `Транзакции с Карти.;ПОС плащане 9.56 EUR V5411656 LIDL| BALGARIYA EOOD SOFIYA 4260***6423 ${ден}.12.|2026 Курс:1.000000`, ...o });
  const acc = iban => ({ account: { iban, scope: 'personal' } });

  it('xlsx (осчетоводено 10.12) после PDF (платено 09.12) → PDF редът се пропуска', async () => {
    await save({ filename: 'move.xlsx', transactions: [posXlsx('2026-12-10', '09')], ...acc('BG34') });
    const b = await save({ filename: 'statement.pdf', transactions: [pos('2026-12-09', '09')], ...acc('BG34') });
    expect(b).toMatchObject({ ok: true, saved: 0, skipped: 1 });
    expect(db.prepare('SELECT COUNT(*) c FROM transactions').get().c).toBe(1);
  });

  it('друга покупка за същата сума в същия магазин (друг ден на плащане) → записва се', async () => {
    await save({ filename: 'move.xlsx', transactions: [posXlsx('2026-12-10', '09')], ...acc('BG34') });
    const b = await save({ filename: 'statement.pdf', transactions: [pos('2026-12-08', '08')], ...acc('BG34') });
    expect(b).toMatchObject({ saved: 1, skipped: 0 });
  });

  it('две еднакви покупки в един ден, старият импорт има само едната → едната се записва', async () => {
    await save({ filename: 'move.xlsx', transactions: [posXlsx('2026-12-10', '09')], ...acc('BG34') });
    const b = await save({ filename: 'statement.pdf', transactions: [pos('2026-12-09', '09'), pos('2026-12-09', '09', { контрагент: 'LIDL BALGARIYA' })], ...acc('BG34') });
    expect(b).toMatchObject({ saved: 1, skipped: 1 });
  });

  it('друга сметка → не е дубликат', async () => {
    await save({ filename: 'move.xlsx', transactions: [posXlsx('2026-12-10', '09')], ...acc('BG34') });
    const b = await save({ filename: 'statement.pdf', transactions: [pos('2026-12-09', '09')], ...acc('BG75') });
    expect(b).toMatchObject({ saved: 1, skipped: 0 });
  });

  it('вноска по кредит: неделя 20.09 (PDF) ↔ 21.09 (xlsx) → един път', async () => {
    const loan = (дата, основание) => card({ дата, контрагент: '', сума: 668.23, scope: 'personal', категория: 'вноска', основание });
    await save({ filename: 'move.xlsx', transactions: [loan('2026-09-21', 'ПОГАСЯВАНЕ НА КРЕДИТ;ПОГАСЯВАНЕ ЛИХВА - 902-1231532/27.11.24')], ...acc('BG34') });
    const b = await save({ filename: 'statement.pdf', transactions: [loan('2026-09-20', 'ПОГАСЯВАНЕ ЛИХВА - 902-1231532/27.11.24')], ...acc('BG34') });
    expect(b).toMatchObject({ saved: 0, skipped: 1 });
  });

  it('месечна такса: същият текст месец по-късно → нова такса', async () => {
    const fee = (дата) => card({ дата, контрагент: '', сума: 5.11, основание: 'МЕСЕЧНА ТАКСА РС', scope: 'personal' });
    await save({ filename: 'a.pdf', transactions: [fee('2026-09-30')], ...acc('BG34') });
    const b = await save({ filename: 'b.pdf', transactions: [fee('2026-10-31')], ...acc('BG34') });
    expect(b).toMatchObject({ saved: 1, skipped: 0 });
  });

  it('xlsx и PDF на една сметка, качени заедно → един път', async () => {
    const b = await save({ filename: 'move.xlsx, statement.pdf', ...acc('BG34'),
      transactions: [posXlsx('2026-12-10', '09', { source_file: 'move.xlsx' }), pos('2026-12-09', '09', { source_file: 'statement.pdf' })] });
    expect(b).toMatchObject({ saved: 1, skipped: 1 });
  });
});

// 13.12.2026: проверката виждаше току-що записания ред от СЪЩИЯ файл → второто от
// две еднакви плащания (две кафета, две тегления по 400 в една минута) изчезваше.
// И: един стар ред „покриваше" колкото нови има — затова повторното качване не
// можеше да внесе липсващото.
describe('еднакви плащания и повторно качване', () => {
  const nyx = (o = {}) => card({ дата: '2026-10-26', сума: 0.8, контрагент: 'NYX*B inkoLTD', scope: 'personal',
    основание: 'Транзакции с Карти.;ПОС плащане 0.80 EUR NY65P33F NYX*B|inkoLTD Sofia 4260***6423 22.10.202|6 Курс:1.000000', ...o });

  it('две еднакви плащания в един файл → и двете се записват', async () => {
    const r = await save({ filename: 'move.xlsx', transactions: [nyx(), nyx()], account: { iban: 'BG34' } });
    expect(r).toMatchObject({ saved: 2, skipped: 0 });
  });

  it('...и с отбелязан файл от прегледа (source_file) — пак и двете', async () => {
    const r = await save({ filename: 'move.xlsx', transactions: [nyx({ source_file: '0:move.xlsx' }), nyx({ source_file: '0:move.xlsx' })], account: { iban: 'BG34' } });
    expect(r).toMatchObject({ saved: 2, skipped: 0 });
  });

  it('старият импорт има едното, файлът — двете → внася се само липсващото', async () => {
    await save({ filename: 'old.xlsx', transactions: [nyx()], account: { iban: 'BG34' } });
    const r = await save({ filename: 'move.xlsx', transactions: [nyx(), nyx()], account: { iban: 'BG34' } });
    expect(r).toMatchObject({ saved: 1, skipped: 1 });
    const again = await save({ filename: 'move.xlsx', transactions: [nyx(), nyx()], account: { iban: 'BG34' } });
    expect(again).toMatchObject({ saved: 0, skipped: 2 });
  });

  it('същият файл, избран два пъти в едно качване → един път', async () => {
    const r = await save({ filename: 'move.xlsx, move.xlsx', transactions: [nyx({ source_file: '0:move.xlsx' }), nyx({ source_file: '1:move.xlsx' })], account: { iban: 'BG34' } });
    expect(r).toMatchObject({ saved: 1, skipped: 1 });
  });

  it('точно същата дата и сума, но друга сметка → не е дубликат', async () => {
    await save({ filename: 'lichna.pdf', transactions: [card({ дата: '2026-05-12', operation: 'Кт', сума: 26689.44, контрагент: '' })], account: { iban: 'BG34' } });
    const r = await save({ filename: 'firma.pdf', transactions: [card({ дата: '2026-05-12', operation: 'Кт', сума: 26689.44, контрагент: '' })], account: { iban: 'BG75' } });
    expect(r).toMatchObject({ saved: 1, skipped: 0 });
  });
});

describe('авторизация + окончателен ред при импорт', () => {
  const AUTH = card({ дата: '2026-09-12', вальор: '2026-09-14', сума: 2108, контрагент: '', scope: 'personal',
    основание: 'Авторизация: ЛЕА ИВОВА ЛАЗАРОВА - УЧЕБНА ТАКСА ЗА 1ВИ СРОК 2026 Г. - 2027|Получател: АМЕРИКАНСКИ КОЛЕЖ' });
  const FINAL = card({ дата: '2026-09-12', вальор: '2026-09-12', сума: 2108, контрагент: 'АМЕРИКАНСКИ КОЛЕЖ В СОФИЯ', scope: 'personal',
    основание: ';ЛЕА ИВОВА ЛАЗАРОВА - УЧЕБНА ТАКСА ЗА 1ВИ СРОК 2026 Г. - 2027|ПОЛУЧАТЕЛ: АМЕРИКАНСКИ КОЛЕЖ В СОФИЯ' });

  it('и двата в един файл → записва се един ред (окончателният)', async () => {
    const r = await save({ filename: 'move.xlsx', transactions: [AUTH, FINAL], account: { iban: 'BG34' } });
    expect(r).toMatchObject({ saved: 1, skipped: 1 });
    expect(db.prepare('SELECT основание FROM transactions').get().основание).toMatch(/^;ЛЕА/);
  });

  it('старият импорт има авторизацията, качваме файла отново → нищо ново', async () => {
    await save({ filename: 'old.xlsx', transactions: [AUTH], account: { iban: 'BG34' } });
    const r = await save({ filename: 'move.xlsx', transactions: [AUTH, FINAL], account: { iban: 'BG34' } });
    expect(r).toMatchObject({ saved: 0, skipped: 2 });
  });
});

describe('висящи към крайното салдо на извлечението', () => {
  const { computeAccountBalances } = require('../lib/accountBalances');
  const IB = 'BG34LICHNA';
  const row = (o) => ({ operation: 'Дт', currency: 'EUR', категория: 'храна', месец: '2026-12', scope: 'personal', account_iban: IB, ...o });
  const xlsx = () => save({ filename: 'move.xlsx', account: { iban: IB, scope: 'personal' }, transactions: [
    row({ дата: '2026-12-10', сума: 30, контрагент: 'BILLA', основание: 'покупка' }),
    row({ дата: '2026-12-12', сума: 89.55, контрагент: 'LIDL', основание: 'Авторизация: ПОС Плащане 89.55 EUR LIDL' }),
    row({ дата: '2026-12-13', сума: 145, контрагент: 'ЛУИС КАРОЛ', основание: 'ИВО 5Б' }),
  ] });
  const pdf = (closing) => save({ filename: 'statement.pdf',
    account: { iban: IB, scope: 'personal', openingBalance: 1000, closingBalance: closing, currency: 'EUR', periodFrom: '2026-12-01', periodTo: '2026-12-13' },
    transactions: [row({ дата: '2026-12-10', сума: 30, контрагент: 'BILLA', основание: 'покупка' })] });
  const balance = () => computeAccountBalances(db, new Date('2026-12-13T12:00:00Z')).акаунти.find(a => a.iban === IB);

  it('редовете от xlsx, които ги няма в пълното извлечение, се пазят като висящи и се вадят', async () => {
    await xlsx();
    const r = await pdf(970);
    expect(r).toMatchObject({ ok: true, saved: 0, skipped: 1 });
    const ids = db.prepare("SELECT id FROM transactions WHERE контрагент IN ('LIDL','ЛУИС КАРОЛ') ORDER BY id").all().map(x => x.id);
    expect(JSON.parse(db.prepare('SELECT pending_json FROM import_sessions WHERE id = ?').get(r.session_id).pending_json)).toEqual(ids);
    expect(balance()).toMatchObject({ balance: 735.45, висящи: { брой: 2, сума: -234.55 } });
  });

  it('непълно извлечение (салдата не се връзват) → без висящи', async () => {
    await xlsx();
    const r = await pdf(980);
    expect(db.prepare('SELECT pending_json FROM import_sessions WHERE id = ?').get(r.session_id).pending_json).toBeNull();
    expect(balance().balance).toBe(980);
  });

  it('PUT /sessions/:id/pending — само редове на същата сметка в последните 7 дни', async () => {
    await xlsx();
    const r = await pdf(970);
    db.prepare('UPDATE import_sessions SET pending_json = NULL WHERE id = ?').run(r.session_id);
    const [billa, lidl] = db.prepare("SELECT id FROM transactions WHERE контрагент IN ('BILLA','LIDL') ORDER BY id").all().map(x => x.id);
    const put = (ids) => fetch(`${base}/api/import/sessions/${r.session_id}/pending`, { method: 'PUT',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids }) }).then(x => x.json().then(j => ({ status: x.status, ...j })));
    expect(await put([lidl])).toMatchObject({ status: 200, ok: true, pending: [lidl], нето: -89.55 });
    expect(balance().balance).toBe(880.45);
    expect(await put([lidl, 999999])).toMatchObject({ status: 400, ids: [999999] });
    const other = await save({ filename: 'firma.xlsx', account: { iban: 'BG75FIRMA', scope: 'business' },
      transactions: [row({ дата: '2026-12-12', сума: 5, контрагент: 'X', account_iban: 'BG75FIRMA' })] });
    const otherId = db.prepare('SELECT id FROM transactions WHERE session_id = ?').get(other.session_id).id;
    expect(await put([otherId])).toMatchObject({ status: 400, ids: [otherId] });
    expect(billa).toBeTruthy();
  });

  it('PATCH /transactions/:id/session — само към качване на същата сметка', async () => {
    const a = await xlsx();
    const b = await pdf(970);
    const lidl = db.prepare("SELECT id FROM transactions WHERE контрагент = 'LIDL'").get().id;
    const patch = (id, session_id) => fetch(`${base}/api/import/transactions/${id}/session`, { method: 'PATCH',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ session_id }) }).then(x => x.json().then(j => ({ status: x.status, ...j })));
    expect(await patch(lidl, b.session_id)).toMatchObject({ status: 200, ok: true, from: a.session_id, to: b.session_id });
    expect(db.prepare('SELECT session_id FROM transactions WHERE id = ?').get(lidl).session_id).toBe(b.session_id);
    const f = await save({ filename: 'firma.xlsx', account: { iban: 'BG75FIRMA', scope: 'business' },
      transactions: [row({ дата: '2026-12-12', сума: 5, контрагент: 'X', account_iban: 'BG75FIRMA' })] });
    expect(await patch(lidl, f.session_id)).toMatchObject({ status: 400 });
    expect(await patch(lidl, 999999)).toMatchObject({ status: 400 });
  });
});
