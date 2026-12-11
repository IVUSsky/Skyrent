// Вноските по разсрочен депозит излизат САМИ — заедно с наемната фактура за
// своя месец.
//
// Досега депозитна фактура излизаше само при активиране (и то само частта „при
// подписване") или с ръчен клик в лентата „Депозит без фактура". При договор с
// 0 при подписване и вноски с наема активирането нямаше какво да издаде, а
// месечните вноски чакаха клик, който никой не правеше. Чл.13 казва „с
// плащането на наема за месец …", затова вноската се издава точно когато се
// издава наемната фактура за този месец.
//
// Само вноската за СЪЩИЯ месец. Пропуснатите от минали месеци остават в лентата
// за ръчно решение — не ги изсипваме със закъснение в чужд месец.

const { depositSchedule } = require('./depositSchedule');

// Вноските „с наема", чийто падеж е точно този месец ('ГГГГ-ММ').
function partsDueWithRent(contract, month) {
  if (!contract || !month) return [];
  return depositSchedule(contract).filter(s => s.when === 'rent' && s.month === month);
}

// С или без ДДС: като предишната депозитна фактура по същия договор — една
// гаранция не бива да е наполовина с ДДС. Без предишна — с ДДС (решението от
// 14.09.2026, същото подразбиране като при активиране).
function vatLikeBefore(db, contractId) {
  const prev = db.prepare(`
    SELECT vat_rate FROM rent_invoices
    WHERE contract_id=? AND type='invoice' AND product='депозит'
    ORDER BY id DESC LIMIT 1
  `).get(contractId);
  return prev ? Number(prev.vat_rate || 0) > 0 : true;
}

function activeRentContract(db, propertyId) {
  return db.prepare(`
    SELECT * FROM contracts
    WHERE property_id=? AND status='active' AND COALESCE(kind,'наем')='наем'
    ORDER BY id DESC LIMIT 1
  `).get(propertyId);
}

// Издава дължимите за месеца вноски. `generate` е generateDepositInvoice от
// routes/invoices.js (подава се отвън — без кръгов require и за да се тества).
// Пазачът за дубликат (договор + вноска) е в generate, затова повторно
// извикване не издава втора фактура.
// Връща по елемент на вноска: { id, invoice_number, total, deposit_part } или
// { skipped, invoice_number?, deposit_part }.
async function issueDepositPartsWithRent(db, { property_id, month, contract, with_vat }, { generate }) {
  const c = contract || activeRentContract(db, property_id);
  if (!c) return [];
  const due = partsDueWithRent(c, month);
  if (!due.length) return [];
  const vat = typeof with_vat === 'boolean' ? with_vat : vatLikeBefore(db, c.id);
  const out = [];
  for (const s of due) {
    try {
      const r = await generate(db, {
        property_id: c.property_id || property_id, contract_id: c.id,
        amount: s.amount, with_vat: vat, month, deposit_part: s.part,
      });
      out.push(r.ok
        ? { id: r.id, invoice_number: r.invoice_number, total: r.total, deposit_part: s.part }
        : { skipped: r.reason, invoice_number: r.invoice_number, deposit_part: s.part });
    } catch (e) {
      out.push({ skipped: 'error', error: e.message, deposit_part: s.part });
    }
  }
  return out;
}

module.exports = { partsDueWithRent, vatLikeBefore, activeRentContract, issueDepositPartsWithRent };
