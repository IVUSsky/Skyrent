// Счетоводният изглед върху огледалото на Stripe (lib/stripeSync.js):
//  • плащанията за период — бруто, такса, нето, коя фактура плащат, с кой
//    превод са стигнали до банката;
//  • преводите (payouts) за период — сумата в банката и от какво е съставена.
//
// Връзката с фактурите е по PaymentIntent: наемите и депозитите — през
// stripe_payments, интернетът — през internet_purchases.

const KIND_BY_TYPE = {
  charge: 'Плащане', payment: 'Плащане',
  refund: 'Връщане', payment_refund: 'Връщане', payment_failure_refund: 'Върнат неуспешен дебит',
  adjustment: 'Корекция / спор', stripe_fee: 'Такса Stripe', application_fee: 'Комисиона',
  application_fee_refund: 'Върната комисиона', transfer: 'Трансфер', contribution: 'Дарение',
  payout_minimum_balance_hold: 'Задържано от Stripe (мин. баланс)',
  payout_minimum_balance_release: 'Освободено от Stripe (мин. баланс)',
};

// Stripe задържа малка сума в баланса при всеки превод и я освобождава при
// следващия. Не са плащания — показват се само в разбивката на превода, където
// влизат в нетото (иначе сверката с банката не излиза).
const HOLD_SQL = "COALESCE(t.type, '') NOT IN ('payout_minimum_balance_hold', 'payout_minimum_balance_release')";

const PRODUCT_LABEL = { 'наем': 'Наем', 'депозит': 'Депозит', 'интернет': 'Интернет' };

// Движенията без самите преводи (те са в stripe_payouts).
function stripePayments(db, from, to) {
  return describeTxns(db, `substr(t.created_at, 1, 10) >= ? AND substr(t.created_at, 1, 10) <= ? AND ${HOLD_SQL}`, [from, to],
    't.created_at, t.id');
}

// Съставът на преводите, пристигнали в периода — ред по ред, по превод.
function stripePayoutLines(db, from, to) {
  return describeTxns(db, `po.arrival_date >= ? AND po.arrival_date <= ?`, [from, to],
    'po.arrival_date, po.id, t.created_at, t.id');
}

function describeTxns(db, where, params, order) {
  const rows = db.prepare(`
    SELECT t.*,
      po.arrival_date AS payout_arrival, po.status AS payout_status, po.amount AS payout_amount,
      (SELECT sp.invoice_id FROM stripe_payments sp WHERE sp.payment_intent_id = t.payment_intent_id
         AND t.payment_intent_id IS NOT NULL ORDER BY sp.id LIMIT 1) AS rent_invoice_id,
      (SELECT ip.id FROM internet_purchases ip WHERE ip.stripe_payment_intent_id = t.payment_intent_id
         AND t.payment_intent_id IS NOT NULL ORDER BY ip.id LIMIT 1) AS internet_purchase_id
    FROM stripe_balance_txns t
    LEFT JOIN stripe_payouts po ON po.id = t.payout_id
    WHERE COALESCE(t.type, '') <> 'payout' AND ${where}
    ORDER BY ${order}`).all(...params);

  const invStmt = db.prepare(`SELECT i.id, i.invoice_number, i.product, i.month, i.total, i.paid_at,
      COALESCE(NULLIF(i.recipient_name, ''), i.tenant_name) AS recipient, p.адрес AS property
    FROM rent_invoices i LEFT JOIN properties p ON p.id = i.property_id WHERE i.id = ?`);
  const ipStmt = db.prepare(`SELECT ip.id, ip.plan_name, ip.invoice_id, a.property_id, p.адрес AS property
    FROM internet_purchases ip LEFT JOIN internet_accounts a ON a.id = ip.account_id
    LEFT JOIN properties p ON p.id = a.property_id WHERE ip.id = ?`);

  return rows.map(t => {
    let inv = null, property = '', what = KIND_BY_TYPE[t.type] || t.type || '';
    let link = 'none';
    if (t.internet_purchase_id) {
      const ip = ipStmt.get(t.internet_purchase_id);
      property = ip?.property || '';
      inv = ip?.invoice_id ? invStmt.get(ip.invoice_id) : null;
      what = (t.amount < 0 ? 'Връщане — ' : '') + `Интернет${ip?.plan_name ? ' · ' + ip.plan_name : ''}`;
      link = 'internet';
    } else if (t.rent_invoice_id) {
      inv = invStmt.get(t.rent_invoice_id);
      property = inv?.property || '';
      what = (t.amount < 0 ? 'Връщане — ' : '') + (PRODUCT_LABEL[inv?.product] || 'Наем');
      link = 'invoice';
    }
    return {
      id: t.id, date: t.created_at, type: t.type, what,
      gross: t.amount, fee: t.fee, net: t.net, currency: t.currency,
      email: t.customer_email || '', description: t.description || '',
      payment_intent: t.payment_intent_id || '',
      invoice_number: inv?.invoice_number || '', invoice_id: inv?.id || null,
      recipient: inv?.recipient || '', property, link,
      available_on: t.available_on, status: t.status,
      payout_id: t.payout_id || '', payout_arrival: t.payout_arrival || '', payout_status: t.payout_status || '',
      payout_amount: t.payout_amount ?? null,
    };
  });
}

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

// Преводите към банката по дата на пристигане, с разбивката им.
function stripePayouts(db, from, to) {
  const payouts = db.prepare(`
    SELECT po.*,
      (SELECT COUNT(*) FROM stripe_balance_txns t WHERE t.payout_id = po.id AND ${HOLD_SQL}) AS n,
      (SELECT COUNT(*) FROM stripe_balance_txns t WHERE t.payout_id = po.id) AS n_all,
      (SELECT COALESCE(SUM(t.amount), 0) FROM stripe_balance_txns t WHERE t.payout_id = po.id) AS gross,
      (SELECT COALESCE(SUM(t.fee), 0) FROM stripe_balance_txns t WHERE t.payout_id = po.id) AS fee,
      (SELECT COALESCE(SUM(t.net), 0) FROM stripe_balance_txns t WHERE t.payout_id = po.id) AS net
    FROM stripe_payouts po
    WHERE po.arrival_date >= ? AND po.arrival_date <= ?
    ORDER BY po.arrival_date, po.id`).all(from, to);
  return payouts.map(p => ({
    id: p.id, amount: p.amount, currency: p.currency, arrival_date: p.arrival_date, created_at: p.created_at,
    status: p.status, automatic: !!p.automatic, descriptor: p.statement_descriptor || '',
    count: p.n, gross: round2(p.gross), fee: round2(p.fee), net: round2(p.net),
    // Сверено: сумата на нетото на движенията = сумата на превода.
    reconciled: !!p.linked && p.n_all > 0 && Math.abs(round2(p.net) - Number(p.amount)) < 0.005,
  }));
}

function paymentTotals(rows) {
  const out = {};
  for (const r of rows) {
    const c = r.currency || '—';
    out[c] = out[c] || { gross: 0, fee: 0, net: 0, n: 0 };
    out[c].gross += Number(r.gross) || 0;
    out[c].fee += Number(r.fee) || 0;
    out[c].net += Number(r.net) || 0;
    out[c].n++;
  }
  for (const c of Object.keys(out)) for (const k of ['gross', 'fee', 'net']) out[c][k] = round2(out[c][k]);
  return out;
}

module.exports = { stripePayments, stripePayoutLines, stripePayouts, paymentTotals };
