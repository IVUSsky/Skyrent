// Какво може счетоводителят (lib/accountantPolicy.js) — сървърната ограда.
const { accountantAllows, settingsForAccountant } = require('./accountantPolicy');

describe('счетоводител — разрешено', () => {
  it.each([
    ['GET', '/api/invoices'],
    ['GET', '/api/invoices/export/csv'],
    ['GET', '/api/invoices/12/pdf'],
    ['GET', '/api/invoices/vat-summary'],
    ['GET', '/api/contracts'],
    ['GET', '/api/contracts/5/signed'],
    ['GET', '/api/properties'],
    ['GET', '/api/settings'],
    ['GET', '/api/accounting/bank'],
    ['GET', '/api/accounting/expenses.csv'],
    ['GET', '/api/announcements'],
    ['POST', '/api/invoices/generate'],
    ['POST', '/api/invoices/deposit'],
    ['POST', '/api/invoices/reconcile'],
    ['POST', '/api/invoices/12/credit-note'],
    ['POST', '/api/invoices/12/send'],
    ['POST', '/api/invoices/12/send-kontrolisi'],
    ['POST', '/api/invoices/12/mark-paid'],
    ['POST', '/api/invoices/12/unmark-paid'],
    ['POST', '/api/announcements/3/dismiss'],
    ['POST', '/api/accounting/stripe/sync'],
    ['GET', '/api/accounting/stripe'],
    ['GET', '/api/accounting/stripe-payouts.csv'],
    ['GET', '/api/vat/overview'],
    ['GET', '/api/vat/period/202611'],
    ['POST', '/api/vat/upload'],
    ['POST', '/api/auth/login'],
    ['POST', '/api/auth/change-password'],
  ])('%s %s', (m, u) => expect(accountantAllows(m, u)).toBe(true));
});

describe('счетоводител — забранено', () => {
  it.each([
    ['DELETE', '/api/invoices/12'],
    ['PUT', '/api/invoices/12'],
    ['POST', '/api/invoices/12/refund'],
    ['POST', '/api/invoices/generate-all'],
    ['PUT', '/api/invoices/settings'],
    ['POST', '/api/contracts'],
    ['PUT', '/api/contracts/5'],
    ['DELETE', '/api/contracts/5'],
    ['POST', '/api/contracts/5/activate'],
    ['PUT', '/api/properties/1'],
    ['PUT', '/api/settings'],
    ['GET', '/api/import/transactions'],
    ['GET', '/api/personal'],
    ['GET', '/api/investments'],
    ['GET', '/api/users'],
    ['GET', '/api/billing'],
    ['GET', '/api/expenses'],
    ['GET', '/api/reports/annual'],
    ['GET', '/api/smart/devices'],
    ['POST', '/api/accounting/bank'],
    ['GET', '/api/invoicesX'],
    ['GET', '/api/contracts/id-image/abc.jpg'],
    ['GET', '/api/properties/inquiries'],
    ['POST', '/api/invoices/12/credit-note/x'],
    ['DELETE', '/api/vat/period/202611'],
    ['POST', '/api/vat/upload/x'],
    ['GET', '/api/vatX'],
  ])('%s %s', (m, u) => expect(accountantAllows(m, u)).toBe(false));
});

it('настройките: само безопасните ключове', () => {
  const out = settingsForAccountant({
    issuer: { name: 'Фирма' }, entity_type: 'company', menu_hidden: [], kontrolisi_email: 'k@x', kontrolisi_auto: true,
    smtp: { pass: 'тайна' }, account_scope_map: { BG: 'business' }, tenant_map: {},
  });
  expect(Object.keys(out).sort()).toEqual(['entity_type', 'issuer', 'kontrolisi_auto', 'kontrolisi_email', 'menu_hidden']);
});
