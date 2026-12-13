// Какво може ролята „счетоводител" (accountant). Решено с Иво на 11.12.2026:
//
//  • Фактури — вижда, издава (наем и депозит), прави кредитни известия, праща
//    (на наемателя и в Controlisy), отбелязва платени и сверява с плащанията.
//    НЕ трие, НЕ редактира издадени, НЕ връща пари по Stripe, НЕ пипа брояча
//    и месечния автомат.
//  • Банка и разходи — само преглед и експорт, само по фирмените сметки, през
//    /api/accounting (не през банковия импорт, който връща и личните движения).
//  • Договори — само четене (вижда и сваля PDF-ите).
//  • Нищо друго: портфейл, лични финанси, инвестиции, смарт, потребители,
//    настройки (освен четене на безопасните ключове — виж settingsForAccountant).
//
// Сървърът го налага сам (server.js), не само скриването в интерфейса —
// акаунтът е на външен човек.

// Само четене (GET/HEAD) под тези префикси.
const READ_PREFIXES = [
  '/api/invoices', '/api/contracts', '/api/properties', '/api/settings',
  '/api/accounting', '/api/announcements', '/api/vat',
];

// Четене, което НЕ му трябва, макар да е под разрешен префикс: снимките на
// личните карти (за фактурата стигат данните от договора) и запитванията от сайта.
const READ_BLOCK = [
  /^\/api\/contracts\/id-image(\/|$)/,
  /^\/api\/properties\/inquiries(\/|$)/,
];

// Записи, които са разрешени — метод + точен път.
const WRITE_RULES = [
  ['POST', /^\/api\/invoices\/generate$/],
  ['POST', /^\/api\/invoices\/deposit$/],
  ['POST', /^\/api\/invoices\/reconcile$/],
  ['POST', /^\/api\/invoices\/\d+\/credit-note$/],
  ['POST', /^\/api\/invoices\/\d+\/send$/],
  ['POST', /^\/api\/invoices\/\d+\/send-kontrolisi$/],
  ['POST', /^\/api\/invoices\/\d+\/mark-paid$/],
  ['POST', /^\/api\/invoices\/\d+\/unmark-paid$/],
  ['POST', /^\/api\/announcements\/\d+\/(dismiss|interest)$/],
  // Обновяване на огледалото от Stripe — чете оттам, пише само локалния кеш.
  ['POST', /^\/api\/accounting\/stripe\/sync$/],
  // Качва файловете по ДДС, свалени от портала на НАП (махането е само за админа).
  ['POST', /^\/api\/vat\/upload$/],
];

const under = (url, p) => url === p || url.startsWith(p + '/');

// url — само пътят, без ?заявка.
function accountantAllows(method, url) {
  const m = String(method || 'GET').toUpperCase();
  if (under(url, '/api/auth')) return true;          // вход, парола, 2FA
  if (m === 'GET' || m === 'HEAD') return READ_PREFIXES.some(p => under(url, p)) && !READ_BLOCK.some(re => re.test(url));
  return WRITE_RULES.some(([wm, re]) => wm === m && re.test(url));
}

// Ключовете от settings, които интерфейсът на счетоводителя ползва. Всичко
// останало (smtp, tenant_map, account_scope_map, ключове и т.н.) не му трябва.
const SETTINGS_FOR_ACCOUNTANT = ['issuer', 'entity_type', 'menu_hidden', 'kontrolisi_email', 'kontrolisi_auto'];

function settingsForAccountant(all) {
  const out = {};
  for (const k of SETTINGS_FOR_ACCOUNTANT) if (all && k in all) out[k] = all[k];
  return out;
}

module.exports = { accountantAllows, settingsForAccountant, READ_PREFIXES, READ_BLOCK, WRITE_RULES };
