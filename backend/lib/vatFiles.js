// Файловете на справка-декларацията по ДДС от портала на НАП („Подадени данни").
//
// Форматът е от ППЗДДС, Приложение № 12 (DEKLAR.TXT, PRODAGBI.TXT, POKUPKI.TXT) и
// Приложение № 15 (VIES.TXT): windows-1251, един запис на ред, полета с фиксирана
// дължина без разделители; текстът е подравнен вляво, числата — вдясно, „." за
// десетични, възможен минус (и „ - 200.00" с интервали). Началните позиции НЕ са
// дадени в правилника — смятат се като натрупана дължина в реда на полетата.
// Редът е проверен с истински файлове от НАП (10 месеца на друга фирма, 12.2026):
// в DEKLAR 01-20 е веднага след 01-01, в POKUPKI ДДС номерът е преди периода.
//
// Затова всеки файл се ПРОВЕРЯВА по правилата на НАП (сборовете по редове,
// дневниците ↔ декларацията). Ако проверката не мине, файлът се отказва с ясна
// грешка — не се показват грешни числа. Без база и без Express — само чисти функции.

const AdmZip = require('adm-zip');

// [код, дължина, вид] — t = текст, n = число; в реда от правилника
const DEKLAR_FIELDS = [
  ['00-01', 15, 't'], ['00-02', 50, 't'], ['00-03', 6, 't'], ['00-04', 50, 't'], ['00-05', 15, 'n'], ['00-06', 15, 'n'],
  ['01-01', 15, 'n'], ['01-20', 15, 'n'], ['01-11', 15, 'n'], ['01-21', 15, 'n'], ['01-12', 15, 'n'], ['01-22', 15, 'n'],
  ['01-23', 15, 'n'], ['01-13', 15, 'n'], ['01-24', 15, 'n'], ['01-14', 15, 'n'], ['01-15', 15, 'n'], ['01-16', 15, 'n'],
  ['01-17', 15, 'n'], ['01-18', 15, 'n'], ['01-19', 15, 'n'],
  ['01-30', 15, 'n'], ['01-31', 15, 'n'], ['01-41', 15, 'n'], ['01-32', 15, 'n'], ['01-42', 15, 'n'], ['01-43', 15, 'n'],
  ['01-33', 4, 'n'],
  ['01-40', 15, 'n'], ['01-50', 15, 'n'], ['01-60', 15, 'n'], ['01-70', 15, 'n'], ['01-71', 15, 'n'], ['01-80', 15, 'n'],
  ['01-81', 15, 'n'], ['01-82', 15, 'n'],
];
const SALES_FIELDS = [
  ['02-00', 15, 't'], ['02-01', 6, 't'], ['02-02', 4, 'n'], ['02-03', 15, 'n'], ['02-04', 2, 't'], ['02-05', 20, 't'],
  ['02-06', 10, 't'], ['02-07', 15, 't'], ['02-08', 50, 't'], ['02-09', 30, 't'],
  ['02-10', 15, 'n'], ['02-20', 15, 'n'], ['02-11', 15, 'n'], ['02-21', 15, 'n'], ['02-12', 15, 'n'], ['02-26', 15, 'n'],
  ['02-22', 15, 'n'], ['02-23', 15, 'n'], ['02-13', 15, 'n'], ['02-24', 15, 'n'], ['02-14', 15, 'n'], ['02-15', 15, 'n'],
  ['02-16', 15, 'n'], ['02-17', 15, 'n'], ['02-18', 15, 'n'], ['02-19', 15, 'n'], ['02-25', 15, 'n'], ['02-27', 2, 't'],
];
const PURCH_FIELDS = [
  ['03-02', 15, 't'], ['03-01', 6, 't'], ['03-03', 4, 'n'], ['03-04', 15, 'n'], ['03-05', 2, 't'], ['03-06', 20, 't'],
  ['03-07', 10, 't'], ['03-08', 15, 't'], ['03-09', 50, 't'], ['03-10', 30, 't'],
  ['03-30', 15, 'n'], ['03-31', 15, 'n'], ['03-41', 15, 'n'], ['03-32', 15, 'n'], ['03-42', 15, 'n'], ['03-43', 15, 'n'],
  ['03-44', 15, 'n'], ['03-45', 2, 't'],
];
// Видове документи, които НЕ влизат в сборовете на декларацията (отчетни/анулирани).
const SALES_EXCL = new Set(['11', '12', '13', '04']);
const PURCH_EXCL = new Set(['11', '12', '13', '94', '05']);
const DOC_TYPES = {
  '01': 'фактура', '02': 'дебитно известие', '03': 'кредитно известие', '07': 'митническа декларация',
  '09': 'протокол', '81': 'отчет за продажбите', '23': 'КИ по чл. 126б',
};
const TOL = 0.05;

class VatFileError extends Error {}

function num(s) {
  const t = String(s || '').replace(/ /g, '').replace(',', '.');
  if (t === '' || t === '-' || t === '.') return 0;
  if (!/^-?\d*\.?\d*$/.test(t)) throw new VatFileError(`не е число: "${s}"`);
  return Number(t);
}

function decode(buf) {
  if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return buf.slice(3).toString('utf8');
  return new TextDecoder('windows-1251').decode(buf);
}

function lines(buf) {
  return decode(buf).replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n').filter(l => l.trim());
}

function cut(line, fields) {
  const total = fields.reduce((s, f) => s + f[1], 0);
  const l = line.padEnd(total);
  const out = {};
  let pos = 0;
  for (const [code, len, kind] of fields) {
    const chunk = l.slice(pos, pos + len);
    pos += len;
    out[code] = kind === 'n' ? num(chunk) : chunk.trim();
  }
  return out;
}

const dateOk = (s) => /^\d\d\/\d\d\/\d{4}$/.test(s || '');
const sum = (r, keys) => keys.reduce((s, k) => s + (r[k] || 0), 0);

function parseDeklar(buf) {
  const ls = lines(buf);
  if (ls.length !== 1) throw new VatFileError(`DEKLAR.TXT трябва да е един ред, а има ${ls.length}`);
  let d;
  try { d = cut(ls[0], DEKLAR_FIELDS); } catch (e) {
    throw new VatFileError(`DEKLAR.TXT: полетата не са прочетени вярно (${e.message})`);
  }
  if (!/^\d{6}$/.test(d['00-03'])) throw new VatFileError(`DEKLAR.TXT: периодът (поле 00-03) не е ГГГГММ: "${d['00-03']}"`);
  if (!/^[A-Z]{2}/.test(d['00-01'])) throw new VatFileError(`DEKLAR.TXT: ДДС номерът (поле 00-01) не прилича на ДДС номер: "${d['00-01']}"`);
  if (Math.abs((d['01-20'] - d['01-40']) - (d['01-50'] - d['01-60'])) > TOL) {
    throw new VatFileError('DEKLAR.TXT: [01-20] − [01-40] не е равно на „за внасяне" − „за възстановяване" — полетата не са прочетени вярно');
  }
  return d;
}

function ledger(buf, fields, kind) {
  const ls = lines(buf);
  const rows = [];
  const bad = [];
  ls.forEach((line, i) => {
    let r;
    try { r = cut(line, fields); } catch (_) { bad.push(i + 1); return; }
    let okv = true, okd;
    if (kind === 's') {
      okv = Math.abs(r['02-10'] - sum(r, ['02-11', '02-12', '02-13', '02-14', '02-15', '02-16', '02-26'])) <= TOL
        && Math.abs(r['02-20'] - sum(r, ['02-21', '02-22', '02-23', '02-24'])) <= TOL;
      okd = dateOk(r['02-06']) && /^\d{6}$/.test(r['02-01']);
    } else {
      okd = dateOk(r['03-07']) && /^\d{6}$/.test(r['03-01']);
    }
    if (!(okv && okd)) bad.push(i + 1);
    rows.push(r);
  });
  if (bad.length) {
    // Файл, приет от НАП, няма нито един такъв ред → полетата не са там, където ги очакваме.
    throw new VatFileError(`${kind === 's' ? 'PRODAGBI.TXT' : 'POKUPKI.TXT'}: ${bad.length} от ${ls.length} реда не минават проверката по правилата на НАП (напр. ред ${bad.slice(0, 3).join(', ')}) — полетата не са прочетени вярно`);
  }
  return rows;
}

const parseSales = (buf) => ledger(buf, SALES_FIELDS, 's');
const parsePurchases = (buf) => ledger(buf, PURCH_FIELDS, 'p');

// VIES.TXT (фиксирани полета) или VIES.CSV („;").
function parseVies(buf) {
  const ls = lines(buf);
  const out = { period: '', rows: [], total: 0, vod: 0 };
  const csv = ls.some(l => l.includes(';'));
  for (const l of ls) {
    const code = l.slice(0, 3);
    const f = csv ? l.split(';') : null;
    if (code === 'VHR') {
      const p = (csv ? f[1] : l.slice(3, 10)).trim();
      const m = p.match(/^(\d\d)\/(\d{4})$/);
      if (m) out.period = m[2] + m[1];
    } else if (code === 'TTR') {
      out.total = num(csv ? f[1] : l.slice(3, 15));
      out.vod = num(csv ? f[2] : l.slice(15, 27));
    } else if (code === 'VIR') {
      const [vat, goods, tri, serv, per] = csv
        ? [f[2], f[3], f[4], f[5], f[6] || '']
        : [l.slice(8, 23), l.slice(23, 35), l.slice(35, 47), l.slice(47, 59), l.slice(59, 66)];
      out.rows.push({ vat: vat.trim(), goods: num(goods), tri: num(tri), serv: num(serv), period: per.trim() });
    }
  }
  if (!out.period) throw new VatFileError('VIES: няма основен запис VHR с период мм/гггг');
  const s = out.rows.reduce((a, r) => a + r.goods + r.tri + r.serv, 0);
  if (out.total && Math.abs(s - out.total) > Math.max(1, TOL * out.rows.length)) {
    throw new VatFileError(`VIES: сборът на редовете (${s.toFixed(2)}) не е равен на общия оборот (${out.total.toFixed(2)}) — полетата не са прочетени вярно`);
  }
  return out;
}

// Видът по името на файла (НАП ги дава и с префикс, напр. „2026-10_DEKLAR.TXT").
function kindOf(name) {
  let n = String(name || '').toUpperCase().split(/[\\/]/).pop();
  n = n.replace(/Т/g, 'T').replace(/Х/g, 'X').replace(/К/g, 'K'); // кирилско „ТХТ"/„К" в имената от правилника
  for (const k of ['DEKLAR', 'PRODAGBI', 'POKUPKI', 'VIES']) if (n.includes(k)) return k;
  return null;
}

// files = [{ name, buf }] — TXT-файлове или ZIP с тях. → { got: {DEKLAR: buf, …}, unknown: [имена] }
function readBundle(files) {
  const { entries, unknown } = entriesOf(files);
  const got = {};
  for (const e of entries) got[e.kind] = e.buf;
  return { got, unknown };
}

// Няколко месеца наведнъж (няколко ZIP-а, или папки с еднакви имена на файлове):
// всеки файл се разпознава по периода, записан вътре в него. Празен дневник (без
// редове) не носи период — разпознава се по името (напр. „2026-10_PRODAGBI.TXT"),
// после по ZIP-а, в който е (един месец в него), после — единственият месец в
// качването; иначе отива в orphans.
// Връща { bundles: { 'ГГГГММ': got }, unknown, orphans }.
function entriesOf(files) {
  const out = [];
  const unknown = [];
  for (const { name, buf } of files) {
    if (/\.zip$/i.test(name || '') || (buf[0] === 0x50 && buf[1] === 0x4b)) {
      let zip;
      try { zip = new AdmZip(buf); } catch (_) { throw new VatFileError(`${name} не е ZIP`); }
      for (const e of zip.getEntries()) {
        if (e.isDirectory || e.header.size > 20 * 1024 * 1024) continue;
        const k = kindOf(e.entryName);
        if (k) out.push({ name: e.entryName, kind: k, buf: e.getData(), zip: name }); else unknown.push(e.entryName);
      }
      continue;
    }
    const k = kindOf(name);
    if (k) out.push({ name, kind: k, buf }); else unknown.push(name);
  }
  return { entries: out, unknown };
}

function periodInside(kind, buf) {
  if (kind === 'DEKLAR') return parseDeklar(buf)['00-03'];
  if (kind === 'PRODAGBI') { const r = parseSales(buf); return r[0] ? r[0]['02-01'] : null; }
  if (kind === 'POKUPKI') { const r = parsePurchases(buf); return r[0] ? r[0]['03-01'] : null; }
  return parseVies(buf).period || null;
}

// „2026-10", „2026_10", „202610" в името на файла или на ZIP-а.
function periodInName(name) {
  const m = String(name || '').match(/(?:^|\D)(20\d\d)[-_. ]?(0[1-9]|1[0-2])(?!\d)/);
  return m ? m[1] + m[2] : null;
}

function readBundles(files) {
  const { entries, unknown } = entriesOf(files);
  const bundles = {};
  const names = {};
  const loose = [];
  const zipPers = {};   // ZIP → периодите на файловете с редове в него
  for (const e of entries) {
    let per;
    try { per = periodInside(e.kind, e.buf); } catch (err) {
      throw new VatFileError(`${e.name}: ${err.message}`);
    }
    if (!per) { loose.push(e); continue; }
    bundles[per] = bundles[per] || {};
    names[per] = names[per] || {};
    if (bundles[per][e.kind]) throw new VatFileError(`два файла ${e.kind} за ${per}: ${names[per][e.kind]} и ${e.name}`);
    bundles[per][e.kind] = e.buf;
    names[per][e.kind] = e.name;
    if (e.zip) (zipPers[e.zip] = zipPers[e.zip] || new Set()).add(per);
  }
  const pers = Object.keys(bundles);
  const orphans = [];
  for (const e of loose) {
    const inZip = e.zip && zipPers[e.zip] && zipPers[e.zip].size === 1 ? [...zipPers[e.zip]][0] : null;
    const per = periodInName(e.name) || inZip || periodInName(e.zip) || (pers.length === 1 ? pers[0] : null);
    if (per && !(bundles[per] && bundles[per][e.kind])) {
      bundles[per] = bundles[per] || {};
      names[per] = names[per] || {};
      bundles[per][e.kind] = e.buf;
      names[per][e.kind] = e.name;
    } else orphans.push(e.name);
  }
  return { bundles, names, unknown, orphans };
}

// Прочита и проверява кръстосано. `got` — новите файлове; `prev` — вече каченото за
// същия месец (при качване на части). Връща { period, vat_id, decl, sales, purch, vies }.
function buildPeriod(got, prev = {}) {
  const res = { ...prev };
  if (got.DEKLAR) res.decl = parseDeklar(got.DEKLAR);
  if (got.PRODAGBI) res.sales = parseSales(got.PRODAGBI);
  if (got.POKUPKI) res.purch = parsePurchases(got.POKUPKI);
  if (got.VIES) res.vies = parseVies(got.VIES);
  const per = (got.DEKLAR && res.decl['00-03'])
    || (got.PRODAGBI && res.sales[0] && res.sales[0]['02-01'])
    || (got.POKUPKI && res.purch[0] && res.purch[0]['03-01'])
    || (got.VIES && res.vies.period)
    || res.period;
  if (!per) throw new VatFileError('не е намерен данъчният период — качете поне DEKLAR.TXT');
  res.period = per;
  res.vat_id = (res.decl && res.decl['00-01']) || (res.sales && res.sales[0] && res.sales[0]['02-00'])
    || (res.purch && res.purch[0] && res.purch[0]['03-02']) || res.vat_id || '';
  crossCheck(res);
  return res;
}

// Правилата на НАП между файловете на един месец.
function crossCheck(res) {
  const per = res.period;
  for (const r of res.sales || []) {
    if (r['02-01'] !== per) throw new VatFileError(`PRODAGBI.TXT е за ${r['02-01']}, а декларацията — за ${per}`);
  }
  for (const r of res.purch || []) {
    if (r['03-01'] !== per) throw new VatFileError(`POKUPKI.TXT е за ${r['03-01']}, а декларацията — за ${per}`);
  }
  if (res.vies && res.vies.period !== per) throw new VatFileError(`VIES е за ${res.vies.period}, а останалите файлове — за ${per}`);
  const d = res.decl;
  if (d && d['00-03'] !== per) throw new VatFileError(`декларацията е за ${d['00-03']}, а дневниците — за ${per}`);
  const ids = new Set([d && d['00-01'], ...(res.sales || []).map(r => r['02-00']), ...(res.purch || []).map(r => r['03-02'])].filter(Boolean));
  if (ids.size > 1) throw new VatFileError(`файловете са на различни ДДС номера: ${[...ids].join(', ')}`);
  if (d && res.sales) {
    if (Math.round(d['00-05']) !== res.sales.length) {
      throw new VatFileError(`декларацията казва ${Math.round(d['00-05'])} документа в дневника на продажбите, а файлът има ${res.sales.length}`);
    }
    const inc = res.sales.filter(r => !SALES_EXCL.has(r['02-04']));
    for (const [dk, sk] of [['01-01', '02-10'], ['01-20', '02-20'], ['01-21', '02-21']]) {
      const tot = inc.reduce((s, r) => s + r[sk], 0);
      if (Math.abs(tot - d[dk]) > Math.max(0.10, 0.001 * inc.length)) {
        throw new VatFileError(`сборът ${sk} от дневника на продажбите (${tot.toFixed(2)}) не е равен на поле ${dk} в декларацията (${d[dk].toFixed(2)})`);
      }
    }
  }
  if (d && res.purch) {
    if (Math.round(d['00-06']) !== res.purch.length) {
      throw new VatFileError(`декларацията казва ${Math.round(d['00-06'])} документа в дневника на покупките, а файлът има ${res.purch.length}`);
    }
    const inc = res.purch.filter(r => !PURCH_EXCL.has(r['03-05']));
    for (const [dk, pk] of [['01-31', '03-31'], ['01-41', '03-41']]) {
      const tot = inc.reduce((s, r) => s + r[pk], 0);
      if (Math.abs(tot - d[dk]) > Math.max(0.10, 0.001 * inc.length)) {
        throw new VatFileError(`сборът ${pk} от дневника на покупките (${tot.toFixed(2)}) не е равен на поле ${dk} в декларацията (${d[dk].toFixed(2)})`);
      }
    }
  }
  return res;
}

// За тестовете: сглобява ред по описанието на полетата (обратното на cut).
function formatRow(values, fields) {
  return fields.map(([code, len, kind]) => {
    const v = values[code];
    if (kind === 'n') return (v == null || v === '' ? '' : Number(v).toFixed(code === '01-33' ? 2 : 2)).padStart(len).slice(-len);
    return String(v == null ? '' : v).padEnd(len).slice(0, len);
  }).join('');
}

module.exports = {
  VatFileError, parseDeklar, parseSales, parsePurchases, parseVies, kindOf, readBundle, readBundles, buildPeriod, crossCheck,
  DEKLAR_FIELDS, SALES_FIELDS, PURCH_FIELDS, SALES_EXCL, PURCH_EXCL, DOC_TYPES,
  _test: { num, decode, cut, formatRow },
};
