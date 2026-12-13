// Събрани пари (в брой) срещу остатъка по предварителните договори.
//
// Повод (13.12.2026, Иво): „искам точна сума на парите, които са събрани —
// важно ми е за Симеоновско". Таблото „Нетно богатство" брои имотите (≈2,7 млн.)
// и НЕ брои банковите сметки, затова не става за въпроса „имам ли за акта".
//
// Какво влиза в сумата:
//  • банковите сметки — салдото по последното извлечение (lib/accountBalances);
//  • Trading 212 — на живо през API (при грешка — последната снимка);
//  • ръчни редове (savings_items) — сметки, които приложението не вижда:
//    T212 на друго име, друга банка, Revolut. Салдото се обновява на ръка.
// Всеки ред може да се изключи (банка/T212 — settings.savings_exclude; ръчен —
// savings_items.включен). Металите и Болгар се показват ОТДЕЛНО: стойността им
// се мени и не са пари в брой.
//
// Цел: остатъкът (purchase_balance_due) по имотите в етап pre_construction —
// договорът е източникът (виж update_simeonovo_2026-10-20), срокът е най-ранният
// purchase_balance_due_date.
//
// ДДС (Иво, 13.12.2026: „сумата е с ДДС, но аз ще го възстановя"): остатъкът се
// плаща С ДДС на акта, а ДДС-то (1/6 от сумата при 20 %) се връща от НАП около
// 3 месеца след това — при имотите с cost_vat_recovered. Затова целта има две
// числа: „на деня на акта" (сума) и „след връщането на ДДС" (нето).

const { savingsHistory } = require('./savingsHistory');

const r2 = n => Math.round((Number(n) || 0) * 100) / 100;

const BANKS = { PRCB: 'ProCredit', UNCR: 'УниКредит', FINV: 'Първа инвестиционна', UBBS: 'ОББ', BPBI: 'Пощенска', RZBB: 'Райфайзен', STSA: 'ДСК' };
const SCOPE_LABEL = { personal: 'лична', business: 'фирмена' };

function bankLabel(iban, scope) {
  const code = String(iban || '').slice(4, 8).toUpperCase();
  const bank = BANKS[code] || code || 'Банка';
  const tail = String(iban || '').slice(-4);
  const sc = SCOPE_LABEL[scope] ? ` (${SCOPE_LABEL[scope]})` : '';
  return `${bank} •${tail}${sc}`;
}

// Общото след последната запетая: „ап.B71, Симеоновско 12" → „Симеоновско 12".
function commonPlace(names) {
  const tails = names.map(n => String(n || '').split(',').pop().trim()).filter(Boolean);
  return tails.length && tails.every(t => t === tails[0]) ? tails[0] : null;
}

// Цели месеци от днес до срока (декември 2026 → юни 2028 = 18).
function monthsUntil(now, deadline) {
  const n = new Date(now), d = new Date(deadline);
  if (isNaN(d)) return null;
  return Math.max(0, (d.getFullYear() - n.getFullYear()) * 12 + (d.getMonth() - n.getMonth()));
}

// Чиста функция (тестваема). balances = computeAccountBalances(db);
// wealth = computeWealth(db) или null; items = редовете от savings_items;
// exclude = масив от ключове; properties = имотите с остатък.
function buildSavings({ balances, wealth, items = [], exclude = [], properties = [], now = new Date() }) {
  const ex = new Set(exclude);
  const rows = [];

  for (const a of balances?.акаунти || []) {
    const key = `bank:${a.iban}`;
    rows.push({
      ключ: key, вид: 'банка', име: bankLabel(a.iban, a.scope), сметка: a.iban,
      сума: a.balance == null ? null : r2(a.balance),
      към_дата: a.as_of || a.opening_as_of || null,
      качено: a.last_import || null,
      източник: a.opening_source === 'statement_closing' ? 'извлечение' : a.opening_source === 'manual' ? 'ръчно салдо' : 'изчислено',
      висящи: a.висящи || null, // неосчетоводени към извлечението — вече извадени от сумата
      включен: !ex.has(key) && a.balance != null,
    });
  }

  const t = wealth?.t212;
  if (t && t.обща_стойност != null) {
    rows.push({
      ключ: 't212', вид: 'брокер', име: 'Trading 212',
      сума: r2(t.обща_стойност),
      към_дата: t.източник === 'live' ? new Date(now).toISOString().slice(0, 10) : (t.snapshot_date || null),
      източник: t.източник === 'live' ? 'на живо' : 'последна снимка',
      включен: !ex.has('t212'),
    });
  }

  for (const it of items) {
    rows.push({
      ключ: `item:${it.id}`, вид: 'ръчно', id: it.id, име: it.име,
      сума: r2(it.сума), към_дата: it.към_дата || null, бележка: it.бележка || '',
      източник: 'ръчно', включен: !!it.включен,
    });
  }

  const общо = r2(rows.filter(r => r.включен).reduce((s, r) => s + (r.сума || 0), 0));

  const отделно = wealth ? {
    злато: r2(wealth.злато?.текуща_стойност),
    сребро: r2(wealth.сребро?.текуща_стойност),
    болгар: r2(wealth.болгар?.текуща_стойност),
  } : null;
  if (отделно) отделно.общо = r2(отделно.злато + отделно.сребро + отделно.болгар);

  let цел = null;
  const due = properties.filter(p => (Number(p.purchase_balance_due) || 0) > 0);
  if (due.length) {
    const сума = r2(due.reduce((s, p) => s + Number(p.purchase_balance_due), 0));
    const dates = due.map(p => p.purchase_balance_due_date).filter(Boolean).sort();
    const срок = dates[0] || null;
    const остава = r2(Math.max(0, сума - общо));
    const месеци = срок ? monthsUntil(now, срок) : null;
    const ддс_обратно = r2(due.filter(p => Number(p.cost_vat_recovered) === 1)
      .reduce((s, p) => s + Number(p.purchase_balance_due) / 6, 0));
    const нето = r2(сума - ддс_обратно);
    цел = {
      име: commonPlace(due.map(p => p.адрес)) || 'Предварителни договори',
      обекти: due.map(p => ({ id: p.id, име: p.адрес, остава: r2(p.purchase_balance_due), срок: p.purchase_balance_due_date || null })),
      сума, срок, остава, месеци,
      нужно_месечно: месеци ? r2(остава / месеци) : (остава > 0 ? остава : 0),
      покрито_pct: сума > 0 ? Math.min(100, Math.round((общо / сума) * 1000) / 10) : null,
      ддс_обратно, нето, остава_нето: r2(Math.max(0, нето - общо)),
    };
  }

  return { редове: rows, общо, отделно, цел, изчислено_на: new Date(now).toISOString() };
}

function loadExclude(db) {
  const row = db.prepare("SELECT value FROM settings WHERE key='savings_exclude'").get();
  if (!row) return [];
  try { const v = JSON.parse(row.value); return Array.isArray(v) ? v : []; } catch { return []; }
}

function saveExclude(db, list) {
  db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('savings_exclude', ?)").run(JSON.stringify([...new Set(list)]));
}

// Събира данните от базата (+ T212 на живо през computeWealth) и вика buildSavings.
async function savingsSummary(db, { now = new Date(), computeWealth, computeAccountBalances } = {}) {
  const balances = computeAccountBalances(db, now);
  let wealth = null;
  try { wealth = computeWealth ? await computeWealth(db) : null; } catch { wealth = null; }
  const items = db.prepare('SELECT * FROM savings_items ORDER BY id').all();
  const properties = db.prepare(`SELECT id, адрес, purchase_balance_due, purchase_balance_due_date, cost_vat_recovered FROM properties
    WHERE lifecycle_stage = 'pre_construction' AND purchase_balance_due > 0 ORDER BY id`).all();
  const s = buildSavings({ balances, wealth, items, exclude: loadExclude(db), properties, now });
  // История/темпо/прогноза — допълнение: ако се счупи, картата пак показва сумата.
  try { s.история = savingsHistory(db, { balances, savings: s, now }); }
  catch (e) { s.история = null; s.история_грешка = e.message; }
  return s;
}

module.exports = { buildSavings, savingsSummary, loadExclude, saveExclude, bankLabel, monthsUntil };
