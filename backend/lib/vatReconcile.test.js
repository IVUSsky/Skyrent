// Сверката на дневниците от НАП със Skyrent (lib/vatReconcile.js).
const V = require('./vatFiles');
const R = require('./vatReconcile');
const { napFiles } = require('./vatTestFixtures.test-helper');

const inv = (id, number, amount, vat, extra = {}) => ({
  id, invoice_number: number, type: 'invoice', amount, vat_amount: vat, total: amount + vat,
  doc_date: '2026-11-05', recipient_name: 'Наемател', property_address: 'ап. 1', ...extra,
});

describe('продажби', () => {
  const { sales } = V.buildPeriod(napFiles({
    per: '202611',
    sales: [
      { number: '0000000101', date: '05/11/2026', base: 1000, vat: 200 },
      { number: '0000000102', date: '06/11/2026', base: 500, vat: 100 },
      { number: '0000000090', date: '10/11/2026', base: -100, vat: -20, type: '03' },
      { number: '0000000077', date: '12/11/2026', base: 40, vat: 8 },
      { number: '0000000060', date: '01/11/2026', base: 70, vat: 14 },
    ],
  }));

  const res = R.reconcileSales({
    ledger: sales,
    invoices: [
      inv(1, '0000000101', 1000, 200),
      inv(2, '102', 500, 99),                                    // без водещите нули; ДДС различно
      inv(3, '0000000090', 100, 20, { type: 'credit_note' }),    // КИ — в Skyrent положителна
      inv(4, '0000000103', 300, 60),                             // няма я в дневника
      inv(5, '0000000104', 80, 16),                              // в дневника на октомври
    ],
    elsewhere: new Map([['60', inv(9, '0000000060', 70, 14, { doc_date: '2026-10-31' })]]),
    otherLedgers: { '202610': new Set(['104']) },
  });
  const by = Object.fromEntries(res.rows.map(r => [r.number, r]));

  it('съвпада по номер, основа и ДДС', () => {
    expect(by['0000000101'].status).toBe('ok');
    expect(by['0000000101'].sky.id).toBe(1);
  });
  it('кредитното известие се сравнява с минус', () => {
    expect(by['0000000090'].status).toBe('ok');
    expect(by['0000000090'].sky.base).toBe(-100);
  });
  it('различна сума → diff', () => expect(by['0000000102'].status).toBe('diff'));
  it('в дневника, а в Skyrent го няма → only_ledger', () => expect(by['0000000077'].status).toBe('only_ledger'));
  it('в Skyrent е с дата в друг месец → other_month', () => {
    expect(by['0000000060'].status).toBe('other_month');
    expect(by['0000000060'].sky.date).toBe('2026-10-31');
  });
  it('фактура от Skyrent без ред в дневника — липсваща или в друг месец', () => {
    expect(res.missing.map(m => [m.number, m.in_period])).toEqual([['0000000103', null], ['0000000104', '202610']]);
    expect(res.counts).toMatchObject({ total: 5, ok: 2, diff: 1, only_ledger: 1, other_month: 1, missing: 1, moved: 1 });
  });
});

describe('покупки', () => {
  const { purch } = V.buildPeriod(napFiles({
    per: '202611',
    purch: [
      { number: 'F-5001', date: '03/11/2026', base: 300, vat: 60, cp: '200000001', name: 'Енерго Про Продажби' },
      { number: '7001', date: '10/11/2026', base: 100, vat: 20, cp: '200000002', name: 'Софийска вода' },
      { number: '7002', date: '12/11/2026', base: 50, vat: 10, cp: '200000003', name: 'Теленор' },
      { number: '7003', date: '15/11/2026', base: 25, vat: 5, cp: '200000004', name: 'А1 България' },
      { number: '9001', date: '30/11/2026', base: 80, vat: 16, type: '09' },
    ],
  }));
  const expenses = [
    { id: 11, invoice_number: '5001', invoice_date: '2026-11-03', supplier_eik: '200000001', amount_no_vat: 300, vat_amount: 60, amount: 360, currency: 'EUR' },
    { id: 12, invoice_number: '', invoice_date: '2026-11-10', amount: 120, vat_amount: 20, currency: 'EUR', bank_tx_id: 501 },
    { id: 13, invoice_number: '8888', invoice_date: '2026-11-20', supplier_name: 'Пропусната', amount: 234.7, amount_no_vat: 195.58, vat_amount: 39.12, currency: 'BGN' },
    { id: 14, invoice_number: '8889', invoice_date: '2026-11-21', amount: 50, vat_amount: 0, currency: 'EUR' },
  ];
  const bank = [
    { id: 501, operation: 'Дт', дата: '2026-11-12', сума: 120, currency: 'EUR', контрагент: 'СОФИЙСКА ВОДА АД', основание: 'вода' },
    { id: 502, operation: 'Дт', дата: '2026-11-14', сума: 60, currency: 'EUR', контрагент: 'ТЕЛЕНОР БЪЛГАРИЯ', основание: 'фактура' },
    { id: 503, operation: 'Дт', дата: '2026-11-15', сума: 60, currency: 'EUR', контрагент: 'ДРУГ', основание: 'нещо' },
    { id: 504, operation: 'Дт', дата: '2026-11-16', сума: 30, currency: 'EUR', контрагент: 'Х', основание: '' },
    { id: 505, operation: 'Дт', дата: '2026-11-17', сума: 30, currency: 'EUR', контрагент: 'Y', основание: '' },
  ];
  const res = R.reconcilePurchases({ period: '202611', ledger: purch, expenses, bank, otherLedgers: {} });
  const by = Object.fromEntries(res.rows.map(r => [r.number, r]));

  it('по номер + ЕИК на доставчика', () => {
    expect(by['F-5001'].status).toBe('ok');
    expect(by['F-5001'].sky.id).toBe(11);
  });
  it('по плащане — и разходът, вързан към плащането, се показва', () => {
    expect(by['7001'].status).toBe('bank');
    expect(by['7001'].bank.id).toBe(501);
    expect(by['7001'].sky.id).toBe(12);
  });
  it('две еднакви плащания — избира по името на доставчика', () => {
    expect(by['7002'].status).toBe('bank');
    expect(by['7002'].bank.id).toBe(502);
  });
  it('две еднакви плащания без име → bank_many (не гадае)', () => expect(by['7003'].status).toBe('bank_many'));
  it('протокол — отделно', () => expect(by['9001'].status).toBe('protocol'));
  it('разходна фактура с ДДС, която я няма в дневника; левовете — в евро', () => {
    expect(res.missing.map(m => m.id)).toEqual([13]);
    expect(res.missing[0].vat).toBeCloseTo(20, 2);
  });
});

describe('плащане към НАП', () => {
  const decl = (o) => ({ '01-50': 0, '01-60': 0, '01-70': 0, '01-71': 0, ...o });
  const bank = [
    { id: 1, operation: 'Дт', дата: '2026-12-10', сума: 210, currency: 'EUR', контрагент: 'ТД НАП', основание: 'ДДС 11.2026' },
    { id: 2, operation: 'Дт', дата: '2026-12-11', сума: 210, currency: 'EUR', контрагент: 'Наем', основание: '' },
  ];
  it('намира плащането след месеца, предпочита НАП/ДДС', () => {
    const p = R.vatPayment({ period: '202611', decl: decl({ '01-50': 210, '01-71': 210 }), bank });
    expect(p.status).toBe('paid');
    expect(p.paid.id).toBe(1);
    expect(p.deadline).toBe('2026-12-14');
  });
  it('без плащане → not_found', () => {
    expect(R.vatPayment({ period: '202611', decl: decl({ '01-50': 99, '01-71': 99 }), bank }).status).toBe('not_found');
  });
  it('приспаднат по чл. 92 → offset; за възстановяване → refund; нищо → nothing', () => {
    expect(R.vatPayment({ period: '202611', decl: decl({ '01-50': 50, '01-70': 50 }), bank }).status).toBe('offset');
    expect(R.vatPayment({ period: '202611', decl: decl({ '01-60': 30 }), bank }).status).toBe('refund');
    expect(R.vatPayment({ period: '202611', decl: decl({}), bank }).status).toBe('nothing');
  });
  it('2025 е в лева — плащане в лева се сравнява без превръщане', () => {
    const p = R.vatPayment({ period: '202511', decl: decl({ '01-50': 391.17, '01-71': 391.17 }),
      bank: [{ id: 3, operation: 'Дт', дата: '2025-12-12', сума: 391.17, currency: 'BGN', контрагент: 'НАП' }] });
    expect(p.status).toBe('paid');
  });
});
