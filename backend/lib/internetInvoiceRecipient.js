// Получателят на автоматичната фактура за интернет (плащане със Stripe).
//
// Досега фактурата взимаше името от портал-акаунта („Марио") и никога не
// поглеждаше договора — затова излизаше без фамилия, адрес и ЕГН/документ,
// докато наемната и депозитната фактура ги вадят от договора (личната карта).
//
// Ред на източниците, както при наема:
//   1. „👤 Получател" на имота (properties.invoice_recipient) — изричната настройка;
//   2. действащият договор за имота на ТОЗИ наемател (интернет или наем);
//   3. името в портала; 4. полето „наемател" на имота.
//
// Договор на имота се ползва и когато не е вързан с портал-акаунт, но НЕ и
// когато е вързан с друг акаунт — иначе съквартирант, купил интернет, би
// получил фактура на името на титуляря.

function parseJson(v) {
  try { return JSON.parse(v || '{}') || {}; } catch (_) { return {}; }
}

function findContract(db, { property_id, user_id }) {
  return db.prepare(`
    SELECT tenant_name, tenant_egn, tenant_address, tenant_mol, tenant_user_id
    FROM contracts
    WHERE property_id=? AND status='active'
      AND (tenant_user_id IS NULL OR tenant_user_id=?)
    ORDER BY (tenant_user_id IS NOT NULL AND tenant_user_id=?) DESC,
             (COALESCE(kind,'наем')='интернет') DESC,
             id DESC
    LIMIT 1
  `).get(property_id, user_id ?? -1, user_id ?? -1);
}

function internetRecipient(db, { property_id, user_id }) {
  const prop = db.prepare('SELECT наемател, invoice_recipient FROM properties WHERE id=?').get(property_id) || {};
  const user = user_id ? db.prepare('SELECT name FROM users WHERE id=?').get(user_id) : null;
  const e = parseJson(prop.invoice_recipient);
  const c = findContract(db, { property_id, user_id }) || {};
  const name = c.tenant_name || user?.name || prop['наемател'] || '';
  return {
    tenant_name: name,
    name:    e.name    || name,
    address: e.address || c.tenant_address || '',
    eik:     e.eik     || c.tenant_egn     || '',
    mol:     e.mol     || c.tenant_mol     || '',
  };
}

module.exports = { internetRecipient };
