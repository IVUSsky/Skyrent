const { orgFilePrefix } = require('./orgFiles');

describe('orgFilePrefix', () => {
  it('org 1 и липсваща организация запазват старите имена', () => {
    expect(orgFilePrefix(1)).toBe('');
    expect(orgFilePrefix(undefined)).toBe('');
    expect(orgFilePrefix(null)).toBe('');
  });
  it('другите организации получават своя представка', () => {
    expect(orgFilePrefix(2)).toBe('o2_');
    expect(orgFilePrefix('17')).toBe('o17_');
  });
  it('невалиден номер не дава представка', () => {
    expect(orgFilePrefix('abc')).toBe('');
    expect(orgFilePrefix(0)).toBe('');
    expect(orgFilePrefix(2.5)).toBe('');
  });
  it('документ от собственик получава и представка на собственика', () => {
    expect(orgFilePrefix(2, 5)).toBe('o2_w5_');
    expect(orgFilePrefix(1, 5)).toBe('w5_');
    expect(orgFilePrefix(2, null)).toBe('o2_');
    expect(orgFilePrefix(2, 0)).toBe('o2_');
  });
});
