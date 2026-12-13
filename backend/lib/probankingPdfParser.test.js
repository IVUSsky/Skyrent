// Редът със сумата в извлечението на ProCredit.
//
// До 25.09.2026 банката печаташе двете суми слепени — в евро и левовата
// равностойност: „102.00199.49КТ". От 26.09.2026 остава само еврото, с
// интервали преди операцията: „37.00    КТ". Докато парсерът чакаше две суми,
// всички нови редове се изхвърляха мълчаливо и импортът показваше само стари
// записи → „всичко е дубликат".
const { AMOUNT_END_RE, matchAmountAnywhere } = require('./probankingPdfParser');

const end = (line) => {
  const m = String(line).match(AMOUNT_END_RE);
  return m ? { eur: m[1], bgn: m[2] || null, op: m[3] } : null;
};

describe('ред със сума в края', () => {
  it('стар формат — две суми, слепени', () => {
    expect(end('102.00199.49КТ')).toEqual({ eur: '102.00', bgn: '199.49', op: 'КТ' });
    expect(end('80.03156.53ДТ')).toEqual({ eur: '80.03', bgn: '156.53', op: 'ДТ' });
  });

  it('нов формат — само евро, с интервали преди операцията', () => {
    expect(end('37.00    КТ')).toEqual({ eur: '37.00', bgn: null, op: 'КТ' });
    expect(end('13.00    ДТ')).toEqual({ eur: '13.00', bgn: null, op: 'ДТ' });
    expect(end('576.00    КТ')).toEqual({ eur: '576.00', bgn: null, op: 'КТ' });
  });

  it('нов формат без интервали също минава', () => {
    expect(end('150.00КТ')).toEqual({ eur: '150.00', bgn: null, op: 'КТ' });
  });

  it('хиляди с интервал', () => {
    expect(end('1 250.00    КТ')).toEqual({ eur: '1 250.00', bgn: null, op: 'КТ' });
    expect(end('1 250.002 445.12КТ')).toEqual({ eur: '1 250.00', bgn: '2 445.12', op: 'КТ' });
  });

  it('ред без операция не е сума', () => {
    expect(end('102.00199.49')).toBeNull();
    expect(end('НАЕМ ГАРАЖ ОКТОМВРИ')).toBeNull();
  });
});

describe('сума вътре в ред', () => {
  it('намира новия формат в компактен едноредов запис', () => {
    const r = matchAmountAnywhere('9148755762026-10-01МЕСЕЧНА ТАКСА РС13.00    ДТ');
    expect(r).toMatchObject({ eur: 13, bgn: null, op: 'ДТ', endsAtLineEnd: true });
  });

  it('намира стария формат', () => {
    const r = matchAmountAnywhere('7180754112026-01-05МЕСЕЧНА ТАКСА РС5.119.99ДТ');
    expect(r).toMatchObject({ op: 'ДТ' });
    expect(r.bgn).not.toBeNull();
  });

  it('дата в текста не се слива със сумата (стария капан)', () => {
    const r = matchAmountAnywhere('ПОС 22.03.24587.31    ДТ');
    expect(r.eur).toBe(587.31);
  });

  it('ред без сума връща null', () => {
    expect(matchAmountAnywhere('СМЕТКА: BG41UNCR70001524109407')).toBeNull();
    expect(matchAmountAnywhere('')).toBeNull();
  });
});

// Салдата и периодът от извлечението. От 26.09.2026 ProCredit печата само
// сумата в евро и крайното салдо оставаше празно → салдото на сметката в
// приложението нямаше котва (13.12.2026: −1 310 € при реални 21 910,85 €).
describe('салдата на извлечението', () => {
  const { statementBalances } = require('./probankingPdfParser');

  it('нов формат — само евро', () => {
    const text = 'Период: 01.10.2026 - 15.11.2026\nНачално САЛДО/Balance Forwarded9 157.96КТ\n…\nКРАЙНО САЛДО21 910.85КТ';
    expect(statementBalances(text, 'EUR')).toEqual({
      openingBalance: 9157.96, closingBalance: 21910.85, periodFrom: '2026-10-01', periodTo: '2026-11-15',
    });
  });

  it('стар формат — евро и лева слепени; взима се валутата на сметката', () => {
    const text = 'Начално САЛДО/Balance Forwarded36 229.8370 859.39КТ\nКРАЙНО САЛДО28 148.4955 053.66КТ';
    expect(statementBalances(text, 'EUR')).toMatchObject({ openingBalance: 36229.83, closingBalance: 28148.49 });
    expect(statementBalances(text, 'BGN')).toMatchObject({ openingBalance: 70859.39, closingBalance: 55053.66 });
  });

  it('стар формат: нулевото крайно салдо на празна подсметка се прескача', () => {
    const text = 'КРАЙНО САЛДО0.000.00КТ\nКРАЙНО САЛДО1 000.001 955.83КТ';
    expect(statementBalances(text, 'EUR').closingBalance).toBe(1000);
  });

  it('дебитно салдо е отрицателно', () => {
    expect(statementBalances('КРАЙНО САЛДО150.00ДТ', 'EUR').closingBalance).toBe(-150);
  });

  it('без салда и период → null', () => {
    expect(statementBalances('нищо', 'EUR')).toEqual({ openingBalance: null, closingBalance: null, periodFrom: null, periodTo: null });
  });
});
