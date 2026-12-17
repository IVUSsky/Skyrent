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
});
