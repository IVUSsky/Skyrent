// Как са растели събраните пари — сбор в края на всеки месец + темпо + прогноза.
//
// Банка: салдото в края на ден d = днешното салдо − движенията след d
// (същите движения и същото чистене на дубликати като lib/accountBalances).
// Всяко извлечение със салдо (начално/крайно) и ръчното салдо са проверка:
// изчисленото трябва да съвпадне с банковото (±1 €). Месец се показва само ако
// има минала проверка на или преди него и след нея няма провалена — иначе
// между двете липсват или се повтарят движения и сумата не е доказана.
// Отрицателно салдо в края на месец също е провал (сметките нямат овърдрафт).
//
// Пример защо (13.12.2026): личната сметка излизаше −883 € в края на януари —
// тогава 45 000 € отиват като заем към Скай, а 18 500 € идват от сметки, които
// приложението не вижда. Без проверката графиката би показала измислен спад.
//
// Trading 212: последната снимка (t212_snapshots.кеш_общо = цялата сметка) към
// края на месеца; преди първата снимка — неизвестно. Ръчни редове: сумата им от
// към_дата нататък (преди това парите са били в някоя от сметките).

const { dedupeAcrossImports } = require('./txDuplicates');
const { toEurAt } = require('./accountBalances');
const { parsePending } = require('./statementPending');

const r2 = n => Math.round((Number(n) || 0) * 100) / 100;
const effDate = t => String(t.вальор || t.дата || '').slice(0, 10);
const TOL = 1;

// Последните n приключили месеца, възходящо: [..., '2026-10-31', '2026-11-30'].
function monthEnds(now, n) {
  const d = new Date(now), y = d.getUTCFullYear(), m = d.getUTCMonth();
  const out = [];
  for (let i = n; i >= 1; i--) out.push(new Date(Date.UTC(y, m - i + 1, 0)).toISOString().slice(0, 10));
  return out;
}

const prevDay = iso => new Date(Date.parse(iso + 'T00:00:00Z') - 864e5).toISOString().slice(0, 10);

// Една банкова сметка. tx = уникалните движения {дата, eur (със знак)};
// checks = [{дата, сума}] — банковото салдо в края на ден „дата“.
// Връща салдата по dates и първата дата, от която нататък са доказани.
function bankSeries({ balanceNow, tx, checks, dates }) {
  const at = d => r2(balanceNow - tx.reduce((s, t) => (t.дата > d ? s + t.eur : s), 0));
  const проверки = checks.map(c => {
    const изчислено = at(c.дата);
    return { дата: c.дата, източник: c.източник, по_банка: r2(c.сума), изчислено, разлика: r2(изчислено - c.сума) };
  });
  const стойности = dates.map(at);
  const fails = [
    ...проверки.filter(c => Math.abs(c.разлика) > TOL).map(c => c.дата),
    ...dates.filter((d, i) => стойности[i] < -TOL),
  ].sort();
  const lastFail = fails.length ? fails[fails.length - 1] : null;
  const passes = проверки.filter(c => Math.abs(c.разлика) <= TOL && (!lastFail || c.дата > lastFail)).map(c => c.дата).sort();
  // Доказано от първата минала проверка след последния провал; без такава — нищо.
  const от = passes.length ? passes[0] : null;
  return { стойности, проверки, от };
}

// Сбор по месеци. accounts = [{ключ, включен, series:{стойности, от}}] за банките;
// t212 = {включен, snaps:[{дата, сума}]}; items = ръчните редове.
function buildHistory({ dates, nowIso, today, banks = [], t212 = null, items = [] }) {
  const points = [...dates, nowIso];
  const values = points.map(() => 0);
  let start = null; // най-ранната дата, от която ВСИЧКИ включени части са доказани
  const later = (a, b) => (a == null ? b : b == null ? a : (a > b ? a : b));

  for (const b of banks) {
    if (!b.включен) continue;
    b.series.стойности.forEach((v, i) => { values[i] += v; });
    values[points.length - 1] += b.balanceNow;
    start = later(start, b.series.от || '9999-12-31');
  }
  if (t212 && t212.включен) {
    const snaps = [...t212.snaps].sort((a, b) => a.дата.localeCompare(b.дата));
    points.forEach((d, i) => {
      if (i === points.length - 1) { values[i] += t212.сега; return; }
      const last = snaps.filter(s => s.дата.slice(0, 10) <= d).pop();
      if (last) values[i] += last.сума;
    });
    start = later(start, snaps.length ? snaps[0].дата.slice(0, 10) : today);
  }
  for (const it of items) {
    if (!it.включен) continue;
    const from = String(it.към_дата || today).slice(0, 10);
    points.forEach((d, i) => { if (i === points.length - 1 || d >= from) values[i] += r2(it.сума); });
  }

  const месеци = points.map((d, i) => ({
    дата: d, сума: r2(values[i]), доказано: start != null && start !== '9999-12-31' && d >= start,
    текущ: i === points.length - 1,
  }));
  return { месеци, доказано_от: start === '9999-12-31' ? null : start };
}

// Темпо = средният месечен ръст на сбора за последните до 3 доказани приключили месеца.
function pace(месеци) {
  const full = месеци.filter(m => m.доказано && !m.текущ);
  if (full.length < 2) return null;
  const k = Math.min(3, full.length - 1);
  const a = full[full.length - 1 - k], b = full[full.length - 1];
  return { на_месец: r2((b.сума - a.сума) / k), от: a.дата, до: b.дата, месеца: k };
}

// Прогноза към срока при това темпо (месеците — дробни, от днес).
function projection({ total, темпо, цел, now }) {
  if (!темпо || !цел?.срок) return null;
  const days = (Date.parse(цел.срок + 'T00:00:00Z') - new Date(now).getTime()) / 864e5;
  const мес = Math.max(0, days / 30.4375);
  const към_срока = r2(total + темпо.на_месец * мес);
  const out = { към_срока, разлика: r2(към_срока - цел.сума), стига: към_срока >= цел.сума };
  // След като НАП върне ДДС-то (около 3 месеца след акта) — нужни са нетните.
  if (цел.ддс_обратно > 0) {
    out.разлика_нето = r2(към_срока - цел.нето);
    out.стига_нето = към_срока >= цел.нето;
  }
  return out;
}

// Зарежда от базата. balances = computeAccountBalances(db); savings = buildSavings(...).
function savingsHistory(db, { balances, savings, now = new Date(), months = 12 }) {
  const dates = monthEnds(now, months);
  const today = new Date(now).toISOString().slice(0, 10);
  const included = new Map(savings.редове.map(r => [r.ключ, r.включен]));

  const sessions = db.prepare(`SELECT id, account_iban, account_currency, opening_balance, closing_balance,
      period_from, period_to, pending_json FROM import_sessions WHERE account_iban IS NOT NULL ORDER BY id`).all();
  let baselines = {};
  try { baselines = JSON.parse(db.prepare("SELECT value FROM settings WHERE key='account_baseline'").get()?.value || '{}') || {}; } catch { baselines = {}; }

  const banks = [];
  for (const a of balances?.акаунти || []) {
    if (a.balance == null) continue;
    const own = sessions.filter(s => s.account_iban === a.iban);
    const ids = own.map(s => s.id);
    const rows = ids.length ? db.prepare(`SELECT id, session_id, дата, вальор, operation, сума, currency, контрагент, основание, месец
        FROM transactions WHERE session_id IN (${ids.map(() => '?').join(',')})`).all(...ids) : [];
    const sorted = rows.map(t => ({ ...t, дата: effDate(t) })).sort((x, y) => x.дата.localeCompare(y.дата) || x.id - y.id);
    const { unique } = dedupeAcrossImports(sorted);
    const tx = unique.map(t => {
      const e = toEurAt(t.сума, t.currency, t.дата);
      return { id: t.id, дата: t.дата, eur: t.operation === 'Кт' ? e : t.operation === 'Дт' ? -e : 0 };
    });
    const checks = [];
    for (const s of own) {
      if (s.opening_balance != null && s.period_from) {
        const d = String(s.period_from).slice(0, 10);
        checks.push({ дата: prevDay(d), сума: toEurAt(s.opening_balance, s.account_currency || 'EUR', d), източник: `начално салдо, извлечение ${s.id}` });
      }
      if (s.closing_balance != null && s.period_to) {
        const d = String(s.period_to).slice(0, 10);
        // крайното салдо е без висящите (в базата са, банката още не ги е осчетоводила)
        const pend = new Set(parsePending(s.pending_json));
        const pendNet = tx.filter(t => pend.has(t.id) && t.дата <= d).reduce((a, t) => a + t.eur, 0);
        checks.push({ дата: d, сума: toEurAt(s.closing_balance, s.account_currency || 'EUR', d) + pendNet,
          източник: `крайно салдо, извлечение ${s.id}${pend.size ? `, с ${pend.size} висящи` : ''}` });
      }
    }
    const man = baselines[a.iban];
    if (man?.opening != null && man.as_of) checks.push({ дата: String(man.as_of).slice(0, 10), сума: Number(man.opening), източник: 'ръчно салдо' });
    banks.push({
      ключ: `bank:${a.iban}`, име: a.iban, включен: !!included.get(`bank:${a.iban}`), balanceNow: a.balance,
      series: bankSeries({ balanceNow: a.balance, tx, checks, dates }),
    });
  }

  let t212 = null;
  const t212row = savings.редове.find(r => r.ключ === 't212');
  if (t212row) {
    let snaps = [];
    try { snaps = db.prepare('SELECT дата, кеш_общо AS сума FROM t212_snapshots WHERE кеш_общо IS NOT NULL ORDER BY дата').all(); } catch { snaps = []; }
    t212 = { включен: t212row.включен, сега: t212row.сума, snaps };
  }
  const items = savings.редове.filter(r => r.вид === 'ръчно').map(r => ({ сума: r.сума, към_дата: r.към_дата, включен: r.включен }));

  const h = buildHistory({ dates, nowIso: today, today, banks, t212, items });
  const темпо = pace(h.месеци);
  return {
    ...h,
    темпо,
    прогноза: projection({ total: savings.общо, темпо, цел: savings.цел, now }),
    проверки: banks.map(b => ({ ключ: b.ключ, доказано_от: b.series.от, проверки: b.series.проверки })),
  };
}

module.exports = { savingsHistory, bankSeries, buildHistory, pace, projection, monthEnds, prevDay };
