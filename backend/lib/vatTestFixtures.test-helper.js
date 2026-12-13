// Синтетични файлове на НАП за тестовете (lib/vatFiles, lib/vatReconcile,
// routes/vat) — по описанието на полетата, кодирани в windows-1251 като истинските.
const { DEKLAR_FIELDS, SALES_FIELDS, PURCH_FIELDS, SALES_EXCL, PURCH_EXCL, _test: { formatRow } } = require('./vatFiles');

// Кирилица А–я → windows-1251 (0xC0–0xFF); останалото — ASCII.
function cp1251(s) {
  return Buffer.from([...s].map(ch => {
    const c = ch.charCodeAt(0);
    if (c < 128) return c;
    if (c >= 0x410 && c <= 0x44f) return c - 0x350;
    throw new Error(`няма го в теста: ${ch}`);
  }));
}

const VAT = 'BG123456789';

// sales: [{ number, date: 'дд/мм/гггг', base, vat, type?, cp?, name? }]
// purch: [{ number, date, base, vat, type?, cp?, name? }]
function napFiles({ per = '202611', vat = VAT, sales = [], purch = [], decl = {} } = {}) {
  const S = sales.map((s, i) => formatRow({
    '02-00': vat, '02-01': per, '02-02': 0, '02-03': i + 1, '02-04': s.type || '01', '02-05': s.number,
    '02-06': s.date, '02-07': s.cp || '999999999', '02-08': s.name || 'Наемател', '02-09': 'наем',
    '02-10': s.base, '02-20': s.vat, '02-11': s.base, '02-21': s.vat,
  }, SALES_FIELDS));
  const P = purch.map((p, i) => formatRow({
    '03-02': vat, '03-01': per, '03-03': 0, '03-04': i + 1, '03-05': p.type || '01', '03-06': p.number,
    '03-07': p.date, '03-08': p.cp || '111111111', '03-09': p.name || 'Доставчик', '03-10': 'услуга',
    '03-31': p.base, '03-41': p.vat,
  }, PURCH_FIELDS));
  const sIn = sales.filter(s => !SALES_EXCL.has(s.type || '01'));
  const pIn = purch.filter(p => !PURCH_EXCL.has(p.type || '01'));
  const tot = (rows, k) => rows.reduce((a, r) => a + r[k], 0);
  const sv = tot(sIn, 'vat'), pv = tot(pIn, 'vat'), diff = sv - pv;
  const D = formatRow({
    '00-01': vat, '00-02': 'Тест ЕООД', '00-03': per, '00-04': 'Управител',
    '00-05': sales.length, '00-06': purch.length,
    '01-01': tot(sIn, 'base'), '01-20': sv, '01-11': tot(sIn, 'base'), '01-21': sv,
    '01-31': tot(pIn, 'base'), '01-41': pv, '01-40': pv,
    '01-50': diff > 0 ? diff : 0, '01-60': diff < 0 ? -diff : 0, '01-71': diff > 0 ? diff : 0,
    ...decl,
  }, DEKLAR_FIELDS);
  const join = (rows) => cp1251(rows.map(r => r + '\r\n').join(''));
  return { DEKLAR: join([D]), PRODAGBI: join(S), POKUPKI: join(P) };
}

module.exports = { cp1251, napFiles, VAT };
