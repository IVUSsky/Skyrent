// Дубликати от двоен импорт на една и съща банкова операция.
//
// ProBanking има два xlsx експорта („по сметка" и „Движения по сметки"), а до
// #227 вторият се четеше с грешни колони → контрагентът оставаше празен. Двата
// експорта записват и името различно („ПЕТЯ ИЛИЕВА СТОЙКОВА" / „Петя Илиева
// Стойкова"), а SQLite сравнява кирилицата case-sensitive. Ключът за дубликат
// (дата + операция + контрагент + сума) не ги хващаше → всеки превод по два пъти.
//
// Еднакво записаните двойки НЕ са дубликат: импортът и без това ги спира, така
// че ако ги има, те са реални отделни преводи (наем + депозит в два превода).

const { normalizeName } = require('./tenantNameMatch');

const RATE = 1.95583;
const toEur = (amt, cur) =>
  (String(cur || 'BGN').toUpperCase() === 'BGN' ? Number(amt || 0) / RATE : Number(amt || 0));

// Един и същ платец ли е? Празен контрагент (стар парсер) минава за същия.
function sameCounterparty(a, b) {
  const na = normalizeName(a), nb = normalizeName(b);
  if (!na || !nb) return true;
  return na === nb;
}

// Кой ред остава: с име > без; с имот > без; с категория > без; после по-новият.
function richness(t) {
  return (String(t.контрагент || '').trim() ? 4 : 0)
       + (t.property_id ? 2 : 0)
       + (t.категория && t.категория !== 'неизвестно' ? 1 : 0);
}

// rows: транзакции {id, дата, operation, контрагент, сума, currency, property_id, категория}
// → [{ keep, drop }] за всяка двойка „същата операция, различно записан контрагент".
function findDuplicatePairs(rows) {
  const groups = new Map();
  for (const t of rows || []) {
    if (!t.дата) continue;
    const key = `${t.дата}|${t.operation || ''}|${Math.round(toEur(t.сума, t.currency) * 100)}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(t);
  }
  const pairs = [];
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    g.sort((a, b) => richness(b) - richness(a) || (b.id || 0) - (a.id || 0));
    const kept = [];
    for (const t of g) {
      const raw = String(t.контрагент || '').trim();
      const twin = kept.find(k => String(k.контрагент || '').trim() !== raw && sameCounterparty(k.контрагент, t.контрагент));
      if (twin) pairs.push({ keep: twin, drop: t });
      else kept.push(t);
    }
  }
  return pairs;
}

// Едно и също банково движение, внесено в два импорта (припокриващи се
// извлечения, с различно разкъсано име или дата на плащане ↔ вальор, което е
// излъгало проверката при импорта) — брои се веднъж. В рамките на една сесия не
// пипаме: два еднакви превода в един ден са реални.
// Ключ: посока + сума + име без интервали. Двойник е запис от ДРУГ импорт, когато:
//  • датата е същата и основанието е същото (един и същ файл, внесен два пъти), или
//  • датата е до 3 дни встрани (дата на плащане ↔ вальор) и основанието е
//    записано РАЗЛИЧНО — т.е. същото движение от друг формат на извлечението.
// Еднакво основание в различни дни = два реални превода (напр. две месечни
// такси в един месец) — не се пипат.
// Ползва се от годишния отчет и от салдата по сметки.
const squash = s => String(s || '').toLowerCase().replace(/[^a-zа-я0-9]+/gi, '');
function dedupeAcrossImports(transactions) {
  const seen = new Map(); let duplicates = 0, duplicates_amount = 0;
  const unique = [];
  const day = d => Date.parse(String(d || '').slice(0, 10)) / 864e5;
  for (const t of transactions || []) {
    const key = [t.operation, (Number(t.сума) || 0).toFixed(2), squash(t.контрагент).slice(0, 12)].join('|');
    const list = seen.get(key) || [];
    const osn = String(t.основание || '').trim();
    const twin = list.find(p => {
      if (p.paired || p.session_id == null || t.session_id == null || p.session_id === t.session_id) return false;
      const dd = Math.abs(p.day - day(t.дата));
      return (dd === 0 && p.osn === osn) || (dd <= 3 && p.osn !== osn);
    });
    if (twin) { twin.paired = true; duplicates++; duplicates_amount += toEur(t.сума, t.currency || ((t.месец || String(t.дата || '').slice(0, 7)) < '2026-01' ? 'BGN' : 'EUR')); continue; }
    list.push({ session_id: t.session_id, day: day(t.дата), osn });
    seen.set(key, list);
    unique.push(t);
  }
  return { unique, duplicates, duplicates_amount };
}

// ── Същото движение от друг формат на извлечението (проверката при импорт) ──
// PDF и xlsx на ProBanking дават РАЗЛИЧНА дата на едно и също движение (картите:
// денят на плащането ↔ денят на осчетоводяване, до 6 дни по-късно; превод в
// неделя: 20.09 ↔ 21.09) и режат текста на различни места („LIDL BALGARIYA EOOD
// SOFIYA" / „LIDL BALGARIYA EOOD", „m Hotel Amsterdam" / „Booking.co m Hotel
// Amsterdam"). Вальор не винаги има. На 13.12.2026 PDF за 01.09–13.12 внесе
// втори път 250 движения, вече дошли от xlsx — проверката „същата дата + същото
// име" не хвана нито едно.

// Картово плащане / теглене: последните 4 цифри на картата + сумата и валутата +
// денят на плащането — от основанието, без интервали и „|" (двата формата ги
// слагат на различни места: „4260***642|3 20.09.|2026" / „4260***6423 20.09. 2026").
// Търси се след „плащане/теглене", защото PDF-ът понякога лепи в началото
// опашката на предишния ред.
function cardKey(основание) {
  const f = String(основание || '').replace(/[\s|]+/g, '').toUpperCase();
  const m = f.match(/(?:ПЛАЩАНЕ|ТЕГЛЕНЕ)(\d[\d.,]*)([A-Z]{3})/);
  if (!m) return null;
  const rest = f.slice(m.index + m[0].length);
  const c = rest.match(/\*{2,}(\d{4})/);
  if (!c) return null;
  const d = rest.slice(c.index + c[0].length).match(/(\d{2})\.(\d{2})\.(\d{4})/);
  if (!d) return null;
  return `${c[1]}|${d[1]}.${d[2]}.${d[3]}|${m[1].replace(/,/g, '')}${m[2]}`;
}

const dayNum = d => Date.parse(String(d || '').slice(0, 10)) / 864e5;

// Контрагент, срязан на различно място: празен, едно и също име, или едното
// започва с другото (без интервали и препинателни знаци).
function looseSameCounterparty(a, b) {
  const x = squash(a), y = squash(b);
  if (!x || !y || x.startsWith(y) || y.startsWith(x)) return true;
  return sameCounterparty(a, b);
}

// a — вече записан ред, b — нов; посоката и сумата са проверени преди това.
//  • карта: ключът от основанието е същият, до 7 дни разлика;
//  • иначе (преводи, такси): до 3 дни разлика, основанието на единия се съдържа
//    в другото, но НЕ е еднакво (еднакъв текст в различни дни = две реални
//    движения, напр. две месечни такси), и контрагентът е съвместим.
function sameMovementShifted(a, b) {
  const dd = Math.abs(dayNum(a.дата) - dayNum(b.дата));
  if (!(dd <= 7)) return false;
  const ka = cardKey(a.основание), kb = cardKey(b.основание);
  if (ka || kb) return !!ka && ka === kb;
  if (dd > 3) return false;
  const oa = squash(stripAuth(a.основание)), ob = squash(stripAuth(b.основание));
  if (oa === ob) return dd === 0 && looseSameCounterparty(a.контрагент, b.контрагент);
  const [short, long] = oa.length <= ob.length ? [oa, ob] : [ob, oa];
  if (short.length < 8 || !long.includes(short)) return false;
  return looseSameCounterparty(a.контрагент, b.контрагент);
}

// ── Авторизация + окончателният ред в ЕДИН файл ──────────────────────────
// xlsx експортът („Движения по сметки") пази „Авторизация: …" и след като
// плащането е осчетоводено — тогава във файла има два реда за едно плащане (напр.
// учебна такса 2 108 € на 12.09.2026). Чакащите авторизации (без окончателен
// ред) са реални и остават. Иначе еднаквите редове в един файл са различни
// плащания и НЕ се сравняват помежду си.
const AUTH_RE = /^\s*авторизация\s*:\s*/i;
function stripAuth(основание) { return String(основание || '').replace(AUTH_RE, ''); }
function isAuthorization(основание) { return AUTH_RE.test(String(основание || '')); }
const sameDayRows = (a, b) => [a.дата, a.вальор].filter(Boolean).some(d => d === b.дата || d === b.вальор);

// → Set от авторизациите, чийто окончателен ред е в същия файл (source_file;
// без него — всички редове са един файл). Всеки окончателен ред покрива една.
function authTwins(txs) {
  const out = new Set();
  const groups = new Map();
  for (const t of txs || []) {
    const k = t.source_file ?? '';
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(t);
  }
  for (const g of groups.values()) {
    const finals = g.filter(t => !isAuthorization(t.основание));
    const used = new Set();
    for (const a of g.filter(t => isAuthorization(t.основание))) {
      const f = finals.find(t => !used.has(t) && t.operation === a.operation &&
        Math.abs(toEur(t.сума, t.currency) - toEur(a.сума, a.currency)) < 0.05 &&
        ((sameDayRows(a, t) && sameCounterparty(a.контрагент, t.контрагент)) || sameMovementShifted(t, a)));
      if (f) { used.add(f); out.add(a); }
    }
  }
  return out;
}

module.exports = { sameCounterparty, findDuplicatePairs, richness, toEur, dedupeAcrossImports,
  cardKey, sameMovementShifted, looseSameCounterparty, isAuthorization, authTwins };
