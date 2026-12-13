// Синхронизация на Stripe баланса в локалните таблици stripe_balance_txns и
// stripe_payouts (виж db/migrations.js).
//
// Защо: банковото извлечение показва само ЕДИН превод от Stripe (payout) — нето,
// след таксите. Счетоводителката трябва да види от какви плащания е съставен,
// колко са таксите и коя фактура плаща всяко. Stripe го знае: всяко движение по
// баланса (balance transaction) носи бруто/такса/нето, а автоматичният превод
// изрежда движенията, които е отнесъл (balanceTransactions.list({ payout })).
//
// Само четене от Stripe — нищо не се създава и не се променя там.
// Само за централния акаунт (org 1); свързаните акаунти (Connect) не са тук.

const DEFAULT_DAYS = 120;

const cents = (n) => (n == null ? null : Math.round(Number(n)) / 100);

// Unix секунди → софийско време „YYYY-MM-DD HH:MM:SS" (за периодите по дата).
const SOFIA = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Europe/Sofia', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
});
function sofia(unix) {
  if (!unix) return null;
  return SOFIA.format(new Date(unix * 1000)).replace('T', ' ');
}
const sofiaDate = (unix) => (unix ? sofia(unix).slice(0, 10) : null);

const idOf = (x) => (x && typeof x === 'object' ? x.id : x) || null;

// Обхожда всички страници на един списък от Stripe.
async function listAll(listFn, params) {
  const out = [];
  let starting_after;
  for (let guard = 0; guard < 200; guard++) {
    const page = await listFn({ limit: 100, ...params, ...(starting_after ? { starting_after } : {}) });
    const data = page?.data || [];
    out.push(...data);
    if (!page?.has_more || !data.length) break;
    starting_after = data[data.length - 1].id;
  }
  return out;
}

// Плащането зад движението: при charge/payment — самото плащане; при
// refund/payment_refund — върнатото плащане; иначе нищо.
function paymentIntentOf(src) {
  if (!src || typeof src !== 'object') return null;
  return idOf(src.payment_intent) || null;
}
function emailOf(src) {
  if (!src || typeof src !== 'object') return null;
  return src.billing_details?.email || src.receipt_email || null;
}

function txnRow(t, payoutId) {
  const src = t.source;
  return {
    id: t.id,
    type: t.type || null,
    reporting_category: t.reporting_category || null,
    amount: cents(t.amount),
    fee: cents(t.fee),
    net: cents(t.net),
    currency: (t.currency || '').toUpperCase() || null,
    created_at: sofia(t.created),
    available_on: sofiaDate(t.available_on),
    status: t.status || null,
    source_id: idOf(src),
    payment_intent_id: paymentIntentOf(src),
    description: t.description || null,
    customer_email: emailOf(src),
    payout_id: payoutId || null,
  };
}

function payoutRow(p) {
  return {
    id: p.id,
    amount: cents(p.amount),
    currency: (p.currency || '').toUpperCase() || null,
    created_at: sofia(p.created),
    arrival_date: sofiaDate(p.arrival_date),
    status: p.status || null,
    method: p.method || null,
    automatic: p.automatic ? 1 : 0,
    description: p.description || null,
    statement_descriptor: p.statement_descriptor || null,
  };
}

function prepare(db) {
  return {
    // payout_id не се трие при повторна синхронизация без превод (COALESCE).
    upsertTxn: db.prepare(`
      INSERT INTO stripe_balance_txns (id, type, reporting_category, amount, fee, net, currency, created_at,
        available_on, status, source_id, payment_intent_id, description, customer_email, payout_id, synced_at)
      VALUES (@id, @type, @reporting_category, @amount, @fee, @net, @currency, @created_at,
        @available_on, @status, @source_id, @payment_intent_id, @description, @customer_email, @payout_id, datetime('now'))
      ON CONFLICT(id) DO UPDATE SET
        type=excluded.type, reporting_category=excluded.reporting_category, amount=excluded.amount,
        fee=excluded.fee, net=excluded.net, currency=excluded.currency, created_at=excluded.created_at,
        available_on=excluded.available_on, status=excluded.status, source_id=excluded.source_id,
        payment_intent_id=COALESCE(excluded.payment_intent_id, stripe_balance_txns.payment_intent_id),
        description=excluded.description,
        customer_email=COALESCE(excluded.customer_email, stripe_balance_txns.customer_email),
        payout_id=COALESCE(excluded.payout_id, stripe_balance_txns.payout_id),
        synced_at=excluded.synced_at`),
    upsertPayout: db.prepare(`
      INSERT INTO stripe_payouts (id, amount, currency, created_at, arrival_date, status, method, automatic,
        description, statement_descriptor, synced_at)
      VALUES (@id, @amount, @currency, @created_at, @arrival_date, @status, @method, @automatic,
        @description, @statement_descriptor, datetime('now'))
      ON CONFLICT(id) DO UPDATE SET
        amount=excluded.amount, currency=excluded.currency, created_at=excluded.created_at,
        arrival_date=excluded.arrival_date, status=excluded.status, method=excluded.method,
        automatic=excluded.automatic, description=excluded.description,
        statement_descriptor=excluded.statement_descriptor, synced_at=excluded.synced_at`),
    isLinked: db.prepare('SELECT linked FROM stripe_payouts WHERE id=?'),
    markLinked: db.prepare('UPDATE stripe_payouts SET linked=1 WHERE id=?'),
  };
}

// Таблиците на огледалото (вика ги db/migrations.js; и тестовете).
function ensureStripeTables(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS stripe_payouts (
    id TEXT PRIMARY KEY,
    amount REAL,
    currency TEXT,
    created_at TEXT,
    arrival_date TEXT,
    status TEXT,
    method TEXT,
    automatic INTEGER,
    description TEXT,
    statement_descriptor TEXT,
    linked INTEGER DEFAULT 0,
    synced_at TEXT
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS stripe_balance_txns (
    id TEXT PRIMARY KEY,
    type TEXT,
    reporting_category TEXT,
    amount REAL,
    fee REAL,
    net REAL,
    currency TEXT,
    created_at TEXT,
    available_on TEXT,
    status TEXT,
    source_id TEXT,
    payment_intent_id TEXT,
    description TEXT,
    customer_email TEXT,
    payout_id TEXT,
    synced_at TEXT
  )`);
  try { db.exec("CREATE INDEX IF NOT EXISTS idx_stripe_txns_payout ON stripe_balance_txns(payout_id)"); } catch(_) {}
  try { db.exec("CREATE INDEX IF NOT EXISTS idx_stripe_txns_pi ON stripe_balance_txns(payment_intent_id)"); } catch(_) {}
  try { db.exec("CREATE INDEX IF NOT EXISTS idx_stripe_txns_created ON stripe_balance_txns(created_at)"); } catch(_) {}
}

// stripe — клиент от SDK (или двойник в тестовете). days — колко назад.
async function syncStripe(db, stripe, { days = DEFAULT_DAYS, now = Date.now() } = {}) {
  if (!stripe) throw new Error('Stripe не е настроен (няма STRIPE_SECRET_KEY)');
  const since = Math.floor(now / 1000) - days * 86400;
  const q = prepare(db);

  // 1) Всички движения по баланса за периода (с плащането зад тях).
  const txns = await listAll(
    (p) => stripe.balanceTransactions.list(p),
    { created: { gte: since }, expand: ['data.source'] },
  );
  db.transaction(() => { for (const t of txns) q.upsertTxn.run(txnRow(t, null)); })();

  // 2) Преводите към банката и какво е отнесъл всеки. Свързваме веднъж —
  //    съставът на автоматичния превод не се променя след създаването му.
  const payouts = await listAll((p) => stripe.payouts.list(p), { created: { gte: since } });
  db.transaction(() => { for (const p of payouts) q.upsertPayout.run(payoutRow(p)); })();

  let linkedPayouts = 0;
  for (const p of payouts) {
    if (!p.automatic) continue;                       // ръчните нямат списък с движения
    if (p.status === 'failed' || p.status === 'canceled') continue;
    if (q.isLinked.get(p.id)?.linked) continue;
    const inPayout = await listAll(
      (prm) => stripe.balanceTransactions.list(prm),
      { payout: p.id, expand: ['data.source'] },
    );
    db.transaction(() => {
      for (const t of inPayout) if (t.type !== 'payout') q.upsertTxn.run(txnRow(t, p.id));
      q.markLinked.run(p.id);
    })();
    linkedPayouts++;
  }

  // 3) Какво още стои в Stripe (не е преведено към банката) — от самия Stripe,
  //    не изчислено: ръчните преводи нямат разбивка и сметката би лъгала.
  let balance = null;
  try {
    const b = await stripe.balance.retrieve();
    const map = (arr) => (arr || []).map(x => ({ amount: cents(x.amount), currency: (x.currency || '').toUpperCase() }));
    balance = { available: map(b.available), pending: map(b.pending) };
  } catch (_) { /* без баланса изгледът пак работи */ }

  const result = { at: new Date(now).toISOString(), ok: true, txns: txns.length, payouts: payouts.length, linked_payouts: linkedPayouts, days, balance };
  saveStatus(db, result);
  return result;
}

function saveStatus(db, status) {
  try {
    db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run('stripe_last_sync', JSON.stringify(status));
  } catch (_) { /* таблицата settings винаги я има; само за всеки случай */ }
}

function lastStatus(db) {
  try {
    const r = db.prepare('SELECT value FROM settings WHERE key=?').get('stripe_last_sync');
    return r ? JSON.parse(r.value) : null;
  } catch (_) { return null; }
}

// Синхронизация с отчет на грешката (за крона и бутона): не хвърля.
async function syncStripeSafe(db, stripe, opts) {
  try {
    return await syncStripe(db, stripe, opts);
  } catch (err) {
    // Пазим кога е била последната успешна и какъв е бил балансът тогава.
    const prev = lastStatus(db);
    const status = {
      at: new Date().toISOString(), ok: false, error: err.message,
      last_ok_at: prev?.ok ? prev.at : (prev?.last_ok_at || null),
      balance: prev?.balance || null,
    };
    saveStatus(db, status);
    return status;
  }
}

module.exports = { ensureStripeTables, syncStripe, syncStripeSafe, lastStatus, _test: { sofia, sofiaDate, txnRow, payoutRow, listAll } };
