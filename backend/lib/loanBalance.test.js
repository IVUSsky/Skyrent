// Остатък по кредит към днес (анюитет от снимката към balance_date).
// Повод (12.2026): метриките, годишният отчет и личният бюджет показваха
// остатъка, въведен през април, без да го намаляват с платените вноски.
const { calcCurrentBalance, loanBalanceNow } = require('./loanBalance');

describe('остатък по кредит', () => {
  it('в месеца на снимката — същият остатък', () => {
    expect(calcCurrentBalance(100000, 1000, 6, '2026-04-22', new Date(2026, 3, 30))).toBe(100000);
  });

  it('след k месеца по формулата за анюитет', () => {
    const r = 0.06 / 12, k = 8, f = Math.pow(1 + r, k);
    const want = Math.round((100000 * f - 1000 * (f - 1) / r) * 100) / 100;
    expect(calcCurrentBalance(100000, 1000, 6, '2026-04-22', new Date(2026, 11, 13))).toBe(want);
    // главницата намалява, но с по-малко от сбора на вноските (част е лихва)
    expect(want).toBeLessThan(100000);
    expect(want).toBeGreaterThan(100000 - 8 * 1000);
  });

  it('лихва 0 се приема за липсваща; остатъкът не пада под нула', () => {
    expect(calcCurrentBalance(5000, 1000, 0, '2026-01-01', new Date(2026, 3, 1))).toBe(5000);
    expect(calcCurrentBalance(5000, 1000, 1, '2026-01-01', new Date(2027, 0, 1))).toBe(0);
  });

  it('липсващи данни → въведеният остатък', () => {
    expect(calcCurrentBalance(50000, 0, 5, '2026-04-22')).toBe(50000);
    expect(calcCurrentBalance(50000, 800, 5, null)).toBe(50000);
    expect(calcCurrentBalance(null, 800, 5, '2026-04-22')).toBe(0);
  });

  it('loanBalanceNow чете колоните на таблицата', () => {
    const l = { остатък: 100000, вноска: 1000, лихва: 6, balance_date: '2026-04-22' };
    const now = new Date(2026, 11, 13);
    expect(loanBalanceNow(l, now)).toBe(calcCurrentBalance(100000, 1000, 6, '2026-04-22', now));
  });
});
