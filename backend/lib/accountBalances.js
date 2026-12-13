// Салдо по сметка (IBAN), всичко в EUR.
//
// Котва = последната ИЗВЕСТНА точка, в която знаем истинското салдо:
//   • manual            — ръчно зададено салдо (settings.account_baseline), в EUR,
//                         „в края на as_of“ → броят се движенията СЛЕД as_of;
//   • statement_closing — крайното салдо от извлечение с известен период
//                         („КРАЙНО САЛДО“ към period_to) → движенията СЛЕД period_to;
//   • pdf_opening       — началното салдо на най-ранното извлечение → движенията
//                         ОТ началото му нататък (старият начин).
// Избира се котвата с най-късна дата (при равенство — ръчната).
//
// Защо (13.12.2026): фирмената сметка показваше −1 310 € при реални 21 910,85 €.
//  1) котвата беше началното салдо от 2022 г. — движенията между 2022 и 2025 г.
//     ги няма в базата, затова сумата не може да излезе;
//  2) едни и същи движения, внесени от xlsx и от PDF, се броят по два пъти;
//  3) новият формат на ProCredit PDF (от 26.09.2026) не даваше крайно салдо.
// Сега котвата е последното извлечение, а движенията след нея минават през
// dedupeAcrossImports (същата логика като годишния отчет).

const { dedupeAcrossImports } = require('./txDuplicates');
const { parsePending } = require('./statementPending');

const RATE = 1.95583;
// Движение без валута: до 31.12.2025 е в лева, след това в евро (както го
// записва импортът). Салдата от извлечението са във валутата, в която
// парсерът ги е прочел (import_sessions.account_currency; по подразбиране EUR,
// както и в самия парсер).
const eraCurrency = (d) => (String(d || '').slice(0, 7) < '2026-01' ? 'BGN' : 'EUR');
const toEurAt = (amount, currency, date) => {
  const cur = String(currency || eraCurrency(date)).toUpperCase();
  const n = Number(amount) || 0;
  return cur === 'BGN' ? n / RATE : n;
};
const effDate = (t) => String(t.вальор || t.дата || '').slice(0, 10);
const r2 = (n) => (n == null ? null : Math.round(n * 100) / 100);

function loadBaselines(db) {
  const row = db.prepare("SELECT value FROM settings WHERE key='account_baseline'").get();
  if (!row) return {};
  try { return JSON.parse(row.value) || {}; } catch { return {}; }
}

// Всички възможни котви за една сметка, най-късната първа.
function anchorsFor(iban, sessions, baselines) {
  const out = [];
  const manual = baselines[iban];
  if (manual?.opening != null) {
    const date = String(manual.as_of || sessions[0]?.month_from || '').slice(0, 10);
    out.push({ source: 'manual', date, amount: Number(manual.opening), amountEur: Number(manual.opening), inclusive: false, rank: 2 });
  }
  for (const s of sessions) {
    if (s.closing_balance != null && s.period_to) {
      out.push({
        source: 'statement_closing', date: s.period_to, amount: Number(s.closing_balance),
        amountEur: toEurAt(s.closing_balance, s.account_currency || 'EUR', s.period_to),
        inclusive: false, rank: 1, session_id: s.id,
        pendingIds: parsePending(s.pending_json), // висящи към крайното салдо — вади ги
      });
    }
  }
  const firstOpening = sessions.find(s => s.opening_balance != null);
  if (firstOpening) {
    const date = firstOpening.period_from || firstOpening.month_from || null;
    out.push({
      source: 'pdf_opening', date, amount: Number(firstOpening.opening_balance),
      amountEur: toEurAt(firstOpening.opening_balance, firstOpening.account_currency || 'EUR', date),
      inclusive: true, rank: 0, session_id: firstOpening.id,
    });
  }
  // при еднаква дата и вид — по-новото качване (може да носи списък с висящи)
  out.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')) || b.rank - a.rank || (b.session_id || 0) - (a.session_id || 0));
  return out;
}

function computeAccountBalances(db, now = new Date()) {
  const allSessions = db.prepare(`
    SELECT id, account_iban, account_scope, account_currency,
           opening_balance, closing_balance, month_from, month_to,
           period_from, period_to, imported_at, filename, pending_json
    FROM import_sessions
    WHERE account_iban IS NOT NULL
    ORDER BY month_from ASC, imported_at ASC
  `).all();

  const byIban = new Map();
  for (const s of allSessions) {
    if (!byIban.has(s.account_iban)) byIban.set(s.account_iban, []);
    byIban.get(s.account_iban).push(s);
  }
  const baselines = loadBaselines(db);

  const accounts = [];
  for (const [iban, sessions] of byIban) {
    const latestSession = sessions[sessions.length - 1];
    const anchor = anchorsFor(iban, sessions, baselines)[0] || null;

    let balance = null, lastTxDate = null, txCount = 0, duplicates = 0, source = null;
    let opening = null, openingAsOf = null, pendingNet = 0, pendingCount = 0;

    if (anchor) {
      source = anchor.source;
      opening = anchor.amount;
      openingAsOf = anchor.date;
      const ids = sessions.map(s => s.id);
      const rows = db.prepare(`
        SELECT id, session_id, дата, вальор, operation, сума, currency, контрагент, основание, месец
        FROM transactions WHERE session_id IN (${ids.map(() => '?').join(',')})
      `).all(...ids)
        .map(t => ({ ...t, дата: effDate(t) }))
        .sort((a, b) => a.дата.localeCompare(b.дата) || a.id - b.id);
      const { unique } = dedupeAcrossImports(rows);
      const from = String(anchor.date || '1970-01-01').slice(0, 10);
      const isAfter = t => (anchor.inclusive ? t.дата >= from : t.дата > from);
      const after = unique.filter(isAfter);
      // Висящи: в базата са (дата ≤ котвата), но не и в крайното салдо → вадят се.
      const pendIds = new Set(anchor.pendingIds || []);
      const pending = pendIds.size ? unique.filter(t => pendIds.has(t.id) && !isAfter(t)) : [];
      pendingNet = pending.reduce((s, t) => s + (t.operation === 'Кт' ? 1 : t.operation === 'Дт' ? -1 : 0) * toEurAt(t.сума, t.currency, t.дата), 0);
      pendingCount = pending.length;
      let kt = 0, dt = 0;
      for (const t of after) {
        const eur = toEurAt(t.сума, t.currency, t.дата);
        if (t.operation === 'Кт') kt += eur;
        else if (t.operation === 'Дт') dt += eur;
      }
      balance = anchor.amountEur + pendingNet + kt - dt;
      txCount = after.length;
      duplicates = rows.filter(isAfter).length - after.length; // само тези след котвата
      lastTxDate = after.length ? after[after.length - 1].дата : from;
    } else if (latestSession.closing_balance != null) {
      // Стари сесии: крайно салдо без период → показваме го както е.
      source = 'pdf_closing_fallback';
      opening = Number(latestSession.closing_balance);
      openingAsOf = latestSession.month_to;
      balance = toEurAt(opening, latestSession.account_currency || 'EUR', openingAsOf);
      lastTxDate = openingAsOf;
    }

    const lastD = lastTxDate || openingAsOf;
    const daysStale = lastD
      ? Math.max(0, Math.floor((now - new Date(String(lastD).slice(0, 10))) / 86400000))
      : null;

    accounts.push({
      iban,
      scope: latestSession.account_scope,
      currency: 'EUR', // салдата са нормализирани в EUR (вкл. BGN истории)
      balance: r2(balance),
      opening: r2(opening),
      opening_eur: anchor ? r2(anchor.amountEur) : (balance != null ? r2(balance) : null),
      opening_as_of: openingAsOf,
      opening_source: source,
      as_of: lastTxDate,
      days_stale: daysStale,
      tx_count: txCount,
      duplicates_skipped: duplicates,
      needs_baseline: balance === null,
      sessions_count: sessions.length,
      // кога е качено последното извлечение — сметка без движения не е „стара"
      last_import: sessions.map(s => String(s.imported_at || '').slice(0, 10)).filter(Boolean).sort().pop() || null,
      висящи: pendingCount ? { брой: pendingCount, сума: r2(pendingNet) } : null,
    });
  }

  accounts.sort((a, b) => (b.balance || 0) - (a.balance || 0));
  const totals = accounts.reduce((acc, a) => {
    const k = a.scope || 'unknown';
    if (a.balance !== null) acc[k] = (acc[k] || 0) + a.balance;
    return acc;
  }, {});

  return {
    акаунти: accounts,
    общо_personal: r2(totals.personal || 0),
    общо_business: r2(totals.business || 0),
    общо: r2(Object.values(totals).reduce((s, v) => s + v, 0)),
  };
}

module.exports = { computeAccountBalances, anchorsFor, eraCurrency, toEurAt };
