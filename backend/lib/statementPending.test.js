// Висящи движения към крайното салдо на извлечението.
const { statementComplete, inPendingWindow, pendingAtClose, parsePending } = require('./statementPending');

describe('пълно извлечение', () => {
  it('начално + Кт − Дт = крайно (±0,05)', () => {
    const rows = [{ operation: 'Кт', сума: 100 }, { operation: 'Дт', сума: 30.5 }];
    expect(statementComplete({ opening: 10, closing: 79.5, rows })).toBe(true);
    expect(statementComplete({ opening: 10, closing: 79.56, rows })).toBe(false);   // липсва ред
    expect(statementComplete({ opening: null, closing: 79.5, rows })).toBe(false);
  });
});

describe('прозорецът — последните 7 дни на периода', () => {
  it('(края − 7 дни, края]', () => {
    expect(inPendingWindow('2026-12-13', '2026-09-01', '2026-12-13')).toBe(true);
    expect(inPendingWindow('2026-12-07', '2026-09-01', '2026-12-13')).toBe(true);
    expect(inPendingWindow('2026-12-06', '2026-09-01', '2026-12-13')).toBe(false);
    expect(inPendingWindow('2026-12-14', '2026-09-01', '2026-12-13')).toBe(false);  // след извлечението — броят се нормално
    expect(inPendingWindow('2026-09-02', '2026-09-01', '2026-09-05')).toBe(true);
    expect(inPendingWindow('2026-08-31', '2026-09-01', '2026-09-05')).toBe(false); // преди периода
  });
});

describe('кои са висящи', () => {
  it('непокритите редове в прозореца, по вальор, ако има', () => {
    const candidates = [
      { id: 1, дата: '2026-12-12' },                        // покрит от извлечението
      { id: 2, дата: '2026-12-12' },                        // висящ
      { id: 3, дата: '2026-11-20' },                        // извън прозореца
      { id: 4, дата: '2026-12-05', вальор: '2026-12-08' },  // по вальор — в прозореца
      { id: 5, дата: '2026-12-15' },                        // след края
    ];
    expect(pendingAtClose({ candidates, covered: new Set([1]), periodFrom: '2026-09-01', periodTo: '2026-12-13' })).toEqual([2, 4]);
  });
  it('parsePending търпи празно и счупено', () => {
    expect(parsePending(null)).toEqual([]);
    expect(parsePending('{x')).toEqual([]);
    expect(parsePending('[3,"4",null]')).toEqual([3, 4]);
  });
});
