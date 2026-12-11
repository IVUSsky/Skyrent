// Вноските по разсрочен депозит излизат сами с наемната фактура за месеца.
// Казусът: договор с 0 при подписване и вноски с наема — активирането нямаше
// какво да издаде, а вноските чакаха ръчен клик. Имената и сумите са измислени.
const Database = require('better-sqlite3');
const { partsDueWithRent, vatLikeBefore, issueDepositPartsWithRent } = require('./depositAutoIssue');

let db;

// Фалшив generateDepositInvoice: пише ред и пази (договор, вноска) като истинския.
function fakeGenerate(calls) {
  let n = 100;
  return async (d, args) => {
    calls.push(args);
    const dup = d.prepare(`SELECT invoice_number FROM rent_invoices WHERE contract_id=? AND product='депозит' AND type='invoice' AND deposit_part=?`).get(args.contract_id, args.deposit_part);
    if (dup) return { ok: false, reason: 'duplicate', invoice_number: dup.invoice_number };
    const num = String(++n);
    const r = d.prepare(`INSERT INTO rent_invoices (invoice_number, type, product, contract_id, deposit_part, vat_rate, total) VALUES (?, 'invoice', 'депозит', ?, ?, ?, ?)`)
      .run(num, args.contract_id, args.deposit_part, args.with_vat ? 20 : 0, args.amount);
    return { ok: true, id: r.lastInsertRowid, invoice_number: num, total: args.amount };
  };
}

beforeEach(() => {
  db = new Database(':memory:');
  db.exec(`
    CREATE TABLE contracts (
      id INTEGER PRIMARY KEY, property_id INTEGER, status TEXT, kind TEXT DEFAULT 'наем',
      tenant_name TEXT, start_date TEXT, deposit REAL,
      deposit_at_signing REAL, deposit_part_1 REAL, deposit_part_2 REAL, deposit_months TEXT
    );
    CREATE TABLE rent_invoices (
      id INTEGER PRIMARY KEY AUTOINCREMENT, invoice_number TEXT, type TEXT, product TEXT,
      contract_id INTEGER, deposit_part INTEGER, vat_rate REAL, total REAL
    );
    -- 0 при подписване, 500 + 500 с първите два наема (старите колони)
    INSERT INTO contracts VALUES (1, 10, 'active', 'наем', 'Петър Петров', '2026-11-04', 1000, 0, 500, 500, NULL);
    -- три вноски с наема (новата колона)
    INSERT INTO contracts VALUES (2, 20, 'active', 'наем', 'Мария Иванова', '2026-11-03', 900, 0, NULL, NULL, '[300,300,300]');
    -- заварен договор: целият депозит при подписване
    INSERT INTO contracts VALUES (3, 30, 'active', 'наем', 'Иван Георгиев', '2026-10-01', 600, NULL, NULL, NULL, NULL);
  `);
});
afterEach(() => db.close());

describe('partsDueWithRent', () => {
  it('дава само вноската за същия месец', () => {
    const c = db.prepare('SELECT * FROM contracts WHERE id=1').get();
    expect(partsDueWithRent(c, '2026-11').map(s => [s.part, s.amount])).toEqual([[2, 500]]);
    expect(partsDueWithRent(c, '2026-12').map(s => [s.part, s.amount])).toEqual([[3, 500]]);
    expect(partsDueWithRent(c, '2027-01')).toEqual([]);
  });

  it('чете и вноските от deposit_months', () => {
    const c = db.prepare('SELECT * FROM contracts WHERE id=2').get();
    expect(partsDueWithRent(c, '2027-01').map(s => [s.part, s.amount])).toEqual([[4, 300]]);
  });

  it('договор без разсрочване не дава нищо с наема — депозитът е при подписване', () => {
    const c = db.prepare('SELECT * FROM contracts WHERE id=3').get();
    expect(partsDueWithRent(c, '2026-10')).toEqual([]);
  });
});

describe('issueDepositPartsWithRent', () => {
  it('издава вноската за месеца с ДДС, когато няма предишна депозитна фактура', async () => {
    const calls = [];
    const out = await issueDepositPartsWithRent(db, { property_id: 10, month: '2026-12' }, { generate: fakeGenerate(calls) });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ deposit_part: 3, total: 500 });
    expect(calls[0]).toMatchObject({ contract_id: 1, amount: 500, deposit_part: 3, month: '2026-12', with_vat: true });
  });

  it('повторното издаване на наема не дава втора депозитна фактура', async () => {
    const calls = [];
    const gen = fakeGenerate(calls);
    await issueDepositPartsWithRent(db, { property_id: 10, month: '2026-11' }, { generate: gen });
    const again = await issueDepositPartsWithRent(db, { property_id: 10, month: '2026-11' }, { generate: gen });
    expect(again[0]).toMatchObject({ skipped: 'duplicate', deposit_part: 2 });
    expect(db.prepare(`SELECT COUNT(*) n FROM rent_invoices WHERE contract_id=1`).get().n).toBe(1);
  });

  it('следва ДДС-то на предишната вноска по същия договор', async () => {
    db.prepare(`INSERT INTO rent_invoices (invoice_number, type, product, contract_id, deposit_part, vat_rate, total) VALUES ('1', 'invoice', 'депозит', 2, 2, 0, 300)`).run();
    expect(vatLikeBefore(db, 2)).toBe(false);
    const calls = [];
    await issueDepositPartsWithRent(db, { property_id: 20, month: '2026-12' }, { generate: fakeGenerate(calls) });
    expect(calls[0]).toMatchObject({ deposit_part: 3, with_vat: false });
  });

  it('месец без вноска и имот без договор не издават нищо', async () => {
    const calls = [];
    expect(await issueDepositPartsWithRent(db, { property_id: 10, month: '2027-03' }, { generate: fakeGenerate(calls) })).toEqual([]);
    expect(await issueDepositPartsWithRent(db, { property_id: 99, month: '2026-11' }, { generate: fakeGenerate(calls) })).toEqual([]);
    expect(calls).toHaveLength(0);
  });

  it('прекратен договор не издава вноски', async () => {
    db.prepare(`UPDATE contracts SET status='terminated' WHERE id=1`).run();
    const calls = [];
    expect(await issueDepositPartsWithRent(db, { property_id: 10, month: '2026-11' }, { generate: fakeGenerate(calls) })).toEqual([]);
  });

  it('грешка при една вноска не хвърля — връща skipped', async () => {
    const out = await issueDepositPartsWithRent(db, { property_id: 10, month: '2026-11' }, { generate: async () => { throw new Error('pdf'); } });
    expect(out[0]).toMatchObject({ skipped: 'error', deposit_part: 2 });
  });
});

describe('installmentLabel — надписът на вноската във фактурата', () => {
  const { installmentLabel } = require('./depositSchedule');

  it('при 0 при подписване вноска 3 в базата е втората от две', () => {
    const c = db.prepare('SELECT * FROM contracts WHERE id=1').get();
    expect(installmentLabel(c, 2)).toBe('вноска 1 от 2 (с наема за ноември)');
    expect(installmentLabel(c, 3)).toBe('вноска 2 от 2 (с наема за декември)');
  });

  it('три вноски с наема — втората от три', () => {
    const c = db.prepare('SELECT * FROM contracts WHERE id=2').get();
    expect(installmentLabel(c, 3)).toBe('вноска 2 от 3 (с наема за декември)');
    expect(installmentLabel(c, 4)).toBe('вноска 3 от 3 (с наема за януари)');
  });

  it('с част при подписване — тя е първата', () => {
    const c = { deposit: 900, deposit_at_signing: 300, deposit_months: '[300,300]', start_date: '2026-11-03' };
    expect(installmentLabel(c, 1)).toBe('вноска 1 от 3 (при подписване)');
    expect(installmentLabel(c, 2)).toBe('вноска 2 от 3 (с наема за ноември)');
  });

  it('вноска извън графика → празно', () => {
    const c = db.prepare('SELECT * FROM contracts WHERE id=1').get();
    expect(installmentLabel(c, 7)).toBe('');
  });
});
