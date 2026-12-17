const express = require('express');
const PDFDocument = require('pdfkit');
const path = require('path');
const fs = require('fs');
const { getAddonChargesForProperty, markDepositsCharged } = require('../lib/addonCharges');
const { notifyTenant } = require('../lib/notify');
const { nextInvoiceNumber, peekNextInvoiceNumber, counterKey } = require('../lib/invoiceNumber');
const { parseRecipients } = require('../lib/email');
const { normalizeSentAt } = require('../lib/sentAt');
const { readSettings: monthlySettings, writeSettings: writeMonthlySettings, runMonthlyInvoicing } = require('../lib/monthlyInvoiceCron');
const { vatSummary, vatRows } = require('../lib/vatSummary');
const { getIssuer, issuerComplete, brandEmailHtml } = require('../lib/branding');
const { orgFilePrefix } = require('../lib/orgFiles');
const { issuerForProperty, issuerForInvoice, nextDocNumber } = require('../lib/invoiceIssuer');
const { reconcileInvoices } = require('../lib/invoiceReconcile');
const { amountToWordsBG } = require('../lib/bgWords');
const { depositSchedule } = require('../lib/depositSchedule');

const FONT_REGULAR = path.join(__dirname, '../fonts/arial.ttf');
const FONT_BOLD    = path.join(__dirname, '../fonts/arialbd.ttf');

// Геометрия на фактурата. Изнесена, за да може тест да я премери срещу
// истинската ширина на етикетите — иначе всяка промяна на текст или на колона
// мълчаливо връща пренасянето и застъпването.
//
// A4 е 595.28 широка, с полета 50 → таблицата стига до 545.28. Всяка колона
// трябва да побира етикета си на ЕДИН ред при 8pt получер, а последната да
// свършва вътре в 545.28.
const PDF_LAYOUT = {
  pageWidth: 595.28,
  margin: 50,
  // блокове ДОСТАВЧИК / ПОЛУЧАТЕЛ.
  // colW беше 240 → десният блок свършваше на 550 при страница до 545.28, тоест
  // дълго име или адрес на получателя се режеше отдясно. 235 го прибира вътре.
  col1: 50, col2: 310, colW: 235,
  // таблица: начало и ширина на всяка колона
  cols: { desc: 50, qty: 305, unit: 340, base: 406, total: 478 },
  cw:   { desc: 250, qty: 30, unit: 62, base: 68, total: 65 },
  // блок със сумите
  tX: 355, tW: 188, tLabelW: 114,
  // етикетите, които трябва да се поберат
  headers: {
    desc: 'Описание на стоката/услугата', qty: 'Кол.', unit: 'Ед. цена',
    base: 'Данъчна основа', total: 'Сума с ДДС',
  },
  totalsLabel: 'ОБЩО ЗА ПЛАЩАНЕ:',
};
// Use DATA_DIR if set (Railway mounts persistent volume at /data) so PDFs
// survive redeploys; fall back to local backend/data for dev.
const DATA_DIR     = process.env.DATA_DIR || path.join(__dirname, '../data');
const PDF_DIR      = path.join(DATA_DIR, 'invoices');
if (!fs.existsSync(PDF_DIR)) fs.mkdirSync(PDF_DIR, { recursive: true });

const BG_MONTHS = ['Януари','Февруари','Март','Април','Май','Юни','Юли','Август','Септември','Октомври','Ноември','Декември'];
function monthLabel(ym) {
  if (!ym) return '';
  const [y, m] = ym.split('-');
  return `${BG_MONTHS[parseInt(m) - 1]} ${y}`;
}
function fmtMoney(n) {
  return Number(n || 0).toLocaleString('bg-BG', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function fmtDate(d) {
  if (!d) return '';
  const dt = new Date(d);
  return `${String(dt.getDate()).padStart(2,'0')}.${String(dt.getMonth()+1).padStart(2,'0')}.${dt.getFullYear()}`;
}

// EUR ↔ BGN fixed conversion rate (Bulgaria adopted EUR on 2026-01-01;
// dual-currency display required by law during the transition year).
const EUR_BGN_RATE = 1.95583;
const eurToBgn = (eur) => Math.round(Number(eur || 0) * EUR_BGN_RATE * 100) / 100;

// Данните на получателя по ред на достоверност:
//   1. `properties.invoice_recipient` — изричната настройка, ако някой я е
//      попълнил (напр. фактура на фирма, различна от наемателя);
//   2. действащият договор — единственото място с трите имена, ЕГН-то и адреса,
//      попълнени от личната карта при подписването;
//   3. полето `properties.наемател` — кратко работно име („Емо", „Никола"),
//      само за да не остане празно.
//
// Втората стъпка липсваше и затова фактурите излизаха без ЕГН и без адрес на
// получателя — и двете са задължителни реквизити по чл.114 ЗДДС. При 36 от 38
// имота настройката е празна, тоест засягаше почти всички.
function buildRecipient(explicit, contract, prop) {
  const e = explicit || {};
  const c = contract || {};
  const p = prop || {};
  return {
    name:    e.name    || c.tenant_name    || p['наемател'] || '',
    address: e.address || c.tenant_address || '',
    eik:     e.eik     || c.tenant_egn     || '',
    mol:     e.mol     || c.tenant_mol     || '',
  };
}

// Етикетът на идентификатора на страната по фактурата.
//
// Досега винаги се печаташе „ЕИК:", включително за физически лица — счетоводно
// това е грешен реквизит. ЕГН е точно 10 цифри, ЕИК/Булстат е 9 или 13, а
// наличието на МОЛ еднозначно значи дружество. Чуждестранните документи
// (напр. белгийски номер „87.05.23-081.24") не са нито едното и се надписват
// неутрално, вместо да им се лепва български реквизит.
function idLabel(value, mol) {
  const raw = String(value || '').trim();
  if (!raw) return 'ЕГН/ЕИК';
  if (mol) return 'ЕИК';
  if (/^\d{10}$/.test(raw)) return 'ЕГН';
  if (/^\d{9}$/.test(raw) || /^\d{13}$/.test(raw)) return 'ЕИК';
  return 'ЕГН/ЕИК';
}


// Invoice number: 10-digit sequential per year, e.g. 2026000001
function getSmtp(db) {
  const row = db.prepare("SELECT value FROM settings WHERE key='smtp'").get();
  if (!row) return null;
  try { return JSON.parse(row.value); } catch { return null; }
}

// Включено ли е авто-изпращане към Kontrolisi (settings.kontrolisi_auto)
function kontrolisiAutoOn(db) {
  const row = db.prepare("SELECT value FROM settings WHERE key='kontrolisi_auto'").get();
  if (!row) return false;
  return row.value === 'true' || row.value === '1' || row.value === true;
}

// Включено ли е авто-генериране на фактура при активиране на договор
function autoInvoiceOnActivateOn(db) {
  const row = db.prepare("SELECT value FROM settings WHERE key='auto_invoice_on_activate'").get();
  if (!row) return false;
  return row.value === 'true' || row.value === '1' || row.value === true;
}

// Изпраща PDF на фактура/КИ към счетоводния (Kontrolisi) имейл. Best-effort —
// ползва се и от ръчния бутон, и от авто-изпращането при генериране.
async function sendInvoiceToKontrolisi(db, inv) {
  // Документ, издаден от собственик (Agency), отива при НЕГОВИЯ счетоводител —
  // никога при счетоводителя на агенцията (друго юридическо лице).
  const { issuer, ownerId } = issuerForInvoice(db, inv);
  const toEmail = ownerId
    ? (db.prepare('SELECT kontrolisi_email FROM owners WHERE id=?').get(ownerId)?.kontrolisi_email || '')
    : db.prepare("SELECT value FROM settings WHERE key='kontrolisi_email'").get()?.value;
  if (!toEmail) return { ok: false, reason: 'no_email' };
  let recipients;
  try { recipients = parseRecipients(toEmail); }
  catch (e) { return { ok: false, reason: e.message }; }
  const resendKey = process.env.RESEND_API_KEY;
  if (!resendKey) return { ok: false, reason: 'no_resend' };
  const filepath = inv.pdf_path ? path.join(PDF_DIR, inv.pdf_path) : null;
  if (!filepath || !fs.existsSync(filepath)) return { ok: false, reason: 'no_pdf' };
  const fromEmail = process.env.RESEND_FROM_EMAIL || 'info@skycapital.pro';
  const isCN = inv.type === 'credit_note';
  const docLabel = isCN ? `Кредитно известие № ${inv.invoice_number}` : `Фактура № ${inv.invoice_number}`;
  const pdfBase64 = fs.readFileSync(filepath).toString('base64');
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${resendKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: `${issuer.name || 'Skyrent'} <${fromEmail}>`,
      to: recipients,
      subject: `${docLabel} — ${inv.recipient_name || inv.tenant_name || ''}`,
      html: `<p>${docLabel} от ${issuer.name || 'Skyrent'} е приложена.</p>`,
      attachments: [{ filename: `${docLabel.replace(/\s/g, '_')}.pdf`, content: pdfBase64 }],
    }),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) return { ok: false, reason: result.message || 'send_error' };
  return { ok: true };
}

// ─── PDF Generator ─────────────────────────────────────────────────────────
// orgId: организацията, чийто е документът (виж lib/orgFiles.js).
function generatePDF(inv, issuer, orgId) {
  return new Promise((resolve, reject) => {
    const isCreditNote = inv.type === 'credit_note';
    const filename = `${orgFilePrefix(orgId, inv.issuer_owner_id)}${isCreditNote ? 'cn' : 'inv'}_${inv.invoice_number}.pdf`;
    const filepath = path.join(PDF_DIR, filename);

    const doc = new PDFDocument({ size: 'A4', margin: 50 });
    const stream = fs.createWriteStream(filepath);
    doc.pipe(stream);
    doc.registerFont('R', FONT_REGULAR);
    doc.registerFont('B', FONT_BOLD);

    const PW = doc.page.width - 100;

    // ── Title bar
    doc.rect(50, 40, PW, 32).fill(isCreditNote ? '#7c3aed' : '#1e40af');
    doc.font('B').fontSize(16).fillColor('#ffffff');
    doc.text(isCreditNote ? 'КРЕДИТНО ИЗВЕСТИЕ' : 'ФАКТУРА', 60, 49);
    doc.font('R').fontSize(10).fillColor('#ffffff');
    doc.text(`№ ${inv.invoice_number}`, PW - 60, 49, { width: 100, align: 'right' });

    // ── Meta row
    let y = 85;
    doc.font('R').fontSize(9).fillColor('#374151');
    doc.text(`Дата на издаване: ${fmtDate(inv.issued_at)}`, 50, y);
    doc.text(`Дата на данъчното събитие: ${fmtDate(inv.tax_event_date || inv.issued_at)}`, 220, y);
    if (inv.due_date) doc.text(`Падеж: ${fmtDate(inv.due_date)}`, 430, y);
    y += 14;
    if (issuer.place) doc.text(`Място на издаване: ${issuer.place}`, 50, y);
    if (inv.payment_type) {
      const ptLabel = inv.payment_type === 'брой' ? 'в брой'
        : inv.payment_type === 'карта' ? 'карта (Stripe)'
        : 'банков превод';
      doc.text(`Начин на плащане: ${ptLabel}`, issuer.place ? 220 : 50, y);
    }
    if (isCreditNote && inv.related_invoice_number) {
      doc.font('B').fillColor('#7c3aed');
      doc.text(`Кредитно известие към фактура № ${inv.related_invoice_number} от ${fmtDate(inv.related_invoice_date)}`, 50, y + (inv.payment_type ? 12 : 0));
      doc.font('R').fillColor('#374151');
      if (inv.credit_note_reason) {
        y += 12;
        doc.text(`Основание: ${inv.credit_note_reason}`, 50, y + 12);
      }
    }

    // ── Issuer / Recipient
    y += 30;
    const { col1, col2, colW } = PDF_LAYOUT;
    doc.rect(col1, y, colW, 14).fill('#f3f4f6');
    doc.rect(col2, y, colW, 14).fill('#f3f4f6');
    doc.font('B').fontSize(8).fillColor('#6b7280');
    doc.text('ДОСТАВЧИК', col1 + 4, y + 3);
    doc.text('ПОЛУЧАТЕЛ', col2 + 4, y + 3);
    y += 16;

    // Всеки ред се вдига с ИСТИНСКАТА си височина, а не с фиксирани 12 точки.
    // Фиксираното отстояние чупеше оформлението веднага щом текстът се пренесе:
    // дълъг адрес на получателя заемаше два реда, но следващият ред (ЕГН) се
    // чертаеше 12 точки по-долу и падаше върху втория ред на адреса.
    const lineAt = (text, x, yy, width) => {
      doc.text(text, x, yy, { width });
      return yy + doc.heightOfString(text, { width });
    };

    // Issuer block
    let iy = y;
    doc.font('B').fontSize(10).fillColor('#111827');
    iy = lineAt(issuer.name || 'Skyrent', col1, iy, colW) + 2;
    doc.font('R').fontSize(9).fillColor('#374151');
    for (const t of [
      issuer.address,
      issuer.eik        && `${idLabel(issuer.eik, issuer.mol)}: ${issuer.eik}`,
      issuer.mol        && `МОЛ: ${issuer.mol}`,
      issuer.vat_number && `ДДС №: ${issuer.vat_number}`,
      issuer.iban       && `IBAN: ${issuer.iban}`,
      issuer.bic        && `BIC: ${issuer.bic}`,
    ]) if (t) iy = lineAt(t, col1, iy, colW) + 1;

    // Recipient block
    let ry = y;
    doc.font('B').fontSize(10).fillColor('#111827');
    ry = lineAt(inv.recipient_name || inv.tenant_name || '', col2, ry, colW) + 2;
    doc.font('R').fontSize(9).fillColor('#374151');
    for (const t of [
      inv.recipient_address,
      inv.recipient_eik && `${idLabel(inv.recipient_eik, inv.recipient_mol)}: ${inv.recipient_eik}`,
      inv.recipient_mol && `МОЛ: ${inv.recipient_mol}`,
    ]) if (t) ry = lineAt(t, col2, ry, colW) + 1;

    y = Math.max(iy, ry) + 20;

    // ── Table
    const { cols, cw } = PDF_LAYOUT;
    doc.rect(50, y, PW, 20).fill('#1e40af');
    doc.font('B').fontSize(8).fillColor('#ffffff');
    doc.text('Описание на стоката/услугата', cols.desc + 4, y + 6, { width: cw.desc });
    doc.text('Кол.', cols.qty, y + 6, { width: cw.qty, align: 'center' });
    doc.text('Ед. цена', cols.unit, y + 6, { width: cw.unit, align: 'right' });
    doc.text('Данъчна основа', cols.base, y + 6, { width: cw.base, align: 'right' });
    doc.text('Сума с ДДС', cols.total, y + 6, { width: cw.total, align: 'right' });
    y += 20;

    const sign = isCreditNote ? -1 : 1;
    const desc = inv.line_description || `Наем за ${monthLabel(inv.month)}${inv.property_address ? ' — ' + inv.property_address : ''}`;
    // Редът расте с описанието. При фиксирани 22 точки дълго описание — напр.
    // депозит с номер на договора и пълния адрес на имота — се пренасяше на
    // втори ред, а долният ръб на реда го режеше наполовина.
    // Текстът се чертае на y+7, затова височината е горно поле 7 + текста + 5.
    doc.font('R').fontSize(9);
    const rowH = Math.max(22, doc.heightOfString(desc, { width: cw.desc }) + 12);
    doc.rect(50, y, PW, rowH).fill('#f9fafb');
    doc.fillColor('#111827');
    doc.text(desc, cols.desc + 4, y + 7, { width: cw.desc });
    doc.text('1', cols.qty, y + 7, { width: cw.qty, align: 'center' });
    doc.text(`${fmtMoney(sign * inv.amount)} EUR`, cols.unit, y + 7, { width: cw.unit, align: 'right' });
    doc.text(`${fmtMoney(sign * inv.amount)} EUR`, cols.base, y + 7, { width: cw.base, align: 'right' });
    doc.text(`${fmtMoney(sign * inv.total)} EUR`,  cols.total, y + 7, { width: cw.total, align: 'right' });
    y += rowH;
    doc.moveTo(50, y).lineTo(50 + PW, y).stroke('#e5e7eb');
    y += 12;

    // ── Totals
    const { tX, tW, tLabelW } = PDF_LAYOUT;
    const addRow = (label, value, bold = false) => {
      if (bold) { doc.font('B').fontSize(10); } else { doc.font('R').fontSize(9); }
      doc.fillColor('#374151').text(label, tX, y, { width: tLabelW });
      doc.text(value, tX + tLabelW, y, { width: tW - tLabelW, align: 'right' });
      y += bold ? 14 : 13;
    };
    addRow('Данъчна основа:', `${fmtMoney(sign * inv.amount)} EUR`);
    if (inv.vat_rate > 0) {
      addRow(`ДДС ${inv.vat_rate}%:`, `${fmtMoney(sign * inv.vat_amount)} EUR`);
    } else {
      addRow('ДДС:', '0,00 EUR');
      doc.font('R').fontSize(7.5).fillColor('#6b7280');
      doc.text('Освободена доставка по чл.45 ЗДДС', tX, y);
      y += 11;
    }
    doc.moveTo(tX, y).lineTo(tX + tW, y).stroke('#374151');
    y += 5;
    addRow('ОБЩО ЗА ПЛАЩАНЕ:', `${fmtMoney(sign * inv.total)} EUR`, true);
    // BGN equivalent (legally required during 2026 EUR-transition year)
    doc.font('R').fontSize(8.5).fillColor('#6b7280');
    doc.text(
      `(${fmtMoney(sign * eurToBgn(inv.total))} лв.)`,
      tX, y, { width: tW, align: 'right' }
    );
    y += 12;
    doc.font('R').fontSize(7).fillColor('#9ca3af');
    doc.text(
      `Превалутиране при официален фиксиран курс 1 EUR = 1,95583 BGN`,
      tX - 60, y, { width: tW + 60, align: 'right' }
    );
    y += 12;

    // ── Сума словом (законово изискване)
    doc.font('R').fontSize(8.5).fillColor('#374151');
    doc.text(`Словом: ${amountToWordsBG(inv.total)}`, 50, y, { width: PW });
    y += 14;

    // ── Notes
    if (inv.notes) {
      y += 10;
      doc.font('R').fontSize(8.5).fillColor('#374151');
      doc.text(`Забележки: ${inv.notes}`, 50, y, { width: PW });
    }

    // ── Footer
    const footerY = doc.page.height - 50;
    doc.moveTo(50, footerY - 8).lineTo(50 + PW, footerY - 8).stroke('#e5e7eb');
    doc.font('R').fontSize(7.5).fillColor('#9ca3af');
    doc.text(
      `Фактурата е издадена автоматично от Skyrent. ` +
      `Валидна без подпис и печат съгласно чл. 114, ал. 1, т. 15 от ЗДДС.`,
      50, footerY - 4, { width: PW, align: 'center' }
    );

    doc.end();
    stream.on('finish', () => resolve({ filepath, filename }));
    stream.on('error', reject);
  });
}

// ─── CSV row for Controlisy / accounting export ────────────────────────────
function toCSVRow(inv, issuer, relatedInv) {
  const isCN = inv.type === 'credit_note';
  const sign  = isCN ? -1 : 1;
  return [
    isCN ? 'Кредитно известие' : 'Фактура',
    inv.invoice_number,
    fmtDate(inv.issued_at),
    fmtDate(inv.tax_event_date || inv.issued_at),
    issuer.name || '',
    issuer.eik || '',
    issuer.vat_number || '',
    inv.recipient_name || inv.tenant_name,
    inv.recipient_eik || '',
    inv.recipient_address || '',
    inv.line_description || `Наем за ${monthLabel(inv.month)}${inv.property_address ? ' — ' + inv.property_address : ''}`,
    String(inv.vat_rate || 0),
    fmtMoney(sign * inv.amount).replace(/\s/g, ''),
    fmtMoney(sign * inv.vat_amount).replace(/\s/g, ''),
    fmtMoney(sign * inv.total).replace(/\s/g, ''),
    inv.payment_type === 'брой' ? 'В брой' : 'Банков превод',
    relatedInv ? relatedInv.invoice_number : '',
    relatedInv ? fmtDate(relatedInv.issued_at) : '',
    inv.credit_note_reason || '',
    inv.notes || '',
  ].map(v => `"${String(v).replace(/"/g, '""')}"`).join(',');
}

const CSV_HEADER = [
  'Тип документ','Номер','Дата на издаване','Дата данъчно събитие',
  'Доставчик','ЕИК доставчик','ДДС № доставчик',
  'Получател','ЕИК получател','Адрес получател',
  'Описание','ДДС ставка %','Данъчна основа','ДДС сума','Обща сума',
  'Начин плащане','Към фактура №','Към фактура дата','Основание КИ','Бележки'
].map(h => `"${h}"`).join(',');

// Reusable invoice creation за плащане с фиксирана БРУТНА сума (вкл. ДДС) —
// ползва се от webhook-а за автоматична фактура при интернет плащане.
// Не минава през invoice_enabled/наем логиката (тя е наем-специфична).
async function createSimpleInvoice(db, {
  property_id, month, gross, payment_type = 'банков превод',
  tenant_name = '', recipient_name = '', recipient_address = '',
  recipient_eik = '', recipient_mol = '', notes = null,
  product = 'наем', line_description = null, vat_rate: vatOverride,
  contract_id = null, paid_at = null, payment_method = null,
}) {
  const { issuer, ownerId } = issuerForProperty(db, property_id);
  const invoice_number = nextDocNumber(db, { ownerId, rent: product === 'наем' });
  // Ставката идва от издателя, освен когато викащият я налага изрично —
  // депозитът може да се издаде и без ДДС (връщаема гаранция).
  const vat_rate   = vatOverride !== undefined && vatOverride !== null
    ? Number(vatOverride)
    : (issuer.vat_rate ? Number(issuer.vat_rate) : 0);
  const grossN     = Math.round(Number(gross || 0) * 100) / 100;
  const net        = vat_rate > 0 ? Math.round(grossN / (1 + vat_rate / 100) * 100) / 100 : grossN;
  const vat_amount = Math.round((grossN - net) * 100) / 100;
  const issued_at  = new Date().toISOString().slice(0, 10);

  const inv = {
    invoice_number, type: 'invoice', property_id, month,
    tenant_name, recipient_name: recipient_name || tenant_name,
    recipient_address, recipient_eik, recipient_mol,
    amount: net, vat_rate, vat_amount, total: grossN,
    payment_type, tax_event_date: issued_at, due_date: null, issued_at, notes,
    product, line_description, issuer_owner_id: ownerId,
  };
  const { filename } = await generatePDF(inv, issuer, db.orgId);

  const r = db.prepare(`
    INSERT INTO rent_invoices
      (invoice_number, type, product, property_id, month, tenant_name, recipient_name,
       recipient_address, recipient_eik, recipient_mol, amount, vat_rate, vat_amount,
       total, payment_type, tax_event_date, due_date, issued_at, pdf_path, notes,
       addons_total, addons_json, contract_id, paid_at, payment_method, issuer_owner_id)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  `).run(
    invoice_number, 'invoice', product, property_id, month, inv.tenant_name,
    inv.recipient_name, inv.recipient_address, inv.recipient_eik, inv.recipient_mol,
    net, vat_rate, vat_amount, grossN,
    payment_type, issued_at, null, issued_at, filename, notes, 0, null, contract_id,
    paid_at || null, paid_at ? (payment_method || null) : null, ownerId
  );
  // Авто-изпращане към счетоводител (Kontrolisi), ако е включено — best-effort
  if (kontrolisiAutoOn(db)) {
    const fresh = db.prepare('SELECT * FROM rent_invoices WHERE id=?').get(r.lastInsertRowid);
    sendInvoiceToKontrolisi(db, fresh).catch(e => console.warn('kontrolisi auto-send failed:', e.message));
  }

  return { id: r.lastInsertRowid, invoice_number, filename, net, vat_amount, total: grossN };
}

// Генерира наемна фактура за имот+месец (rent + ДДС + addons + депозити).
// Ползва се от route POST /generate И от авто-генерирането при активиране на
// договор. Връща { ok:false, reason } за бизнес-случаи (без имот / без
// фактуриране / дубликат); хвърля само при неочаквана грешка.
async function generateRentInvoice(db, { property_id, month, payment_type, notes, tax_event_date, due_date }) {
  const prop = db.prepare('SELECT * FROM properties WHERE id = ?').get(property_id);
  if (!prop) return { ok: false, reason: 'no_property' };
  if (!prop.invoice_enabled) return { ok: false, reason: 'not_enabled' };
  // Дубликат = вече издадена фактура за НАЕМ за същия имот и месец. Филтърът по
  // продукт е задължителен: без него интернет фактурата за същия месец блокира
  // наема. Старите записи са с product NULL — те са наеми.
  const existing = db.prepare(`
    SELECT id FROM rent_invoices
    WHERE property_id=? AND month=? AND type='invoice'
      AND (product IS NULL OR product='наем')
  `).get(property_id, month);
  if (existing) return { ok: false, reason: 'duplicate', id: existing.id };

  let recipient = {};
  try { recipient = JSON.parse(prop.invoice_recipient || '{}'); } catch {}

  // Данните на получателя по ред: изричната настройка на имота → действащият
  // договор → голото поле „наемател".
  //
  // Договорът е единственото място с трите имена, ЕГН-то и адреса — те идват
  // от личната карта при подписването. Полето „наемател" на имота е кратко
  // работно име („Емо", „Никола"), а `invoice_recipient` е празен при 36 от 38
  // имота, затова фактурите излизаха без ЕГН и без адрес на получателя —
  // и двете са задължителни реквизити по чл.114 ЗДДС.
  const tenantC = db.prepare(`
    SELECT tenant_name, tenant_egn, tenant_address, tenant_mol
    FROM contracts WHERE property_id=? AND status='active' AND COALESCE(kind,'наем')='наем'
    ORDER BY id DESC LIMIT 1
  `).get(property_id);
  const rcp = buildRecipient(recipient, tenantC, prop);

  const { issuer, ownerId } = issuerForProperty(db, property_id);
  const invoice_number = nextDocNumber(db, { ownerId, rent: true });
  const vat_rate  = prop.vat_exempt ? 0 : (issuer.vat_rate ? Number(issuer.vat_rate) : 0);
  const fullRent  = Number(prop['наем'] || 0);

  // Про-рата за първия непълен месец: договор, започващ след 1-во число →
  // наем на ден = (месечен наем × 12) ÷ 365, умножен по оставащите дни
  // от началната дата до края на месеца включително.
  let rent = fullRent;
  let prorataNote = null;
  const startedC = db.prepare(
    "SELECT start_date FROM contracts WHERE property_id=? AND status='active' AND COALESCE(kind,'наем')='наем' AND start_date LIKE ? ORDER BY id DESC LIMIT 1"
  ).get(property_id, month + '%');
  const startDay = startedC ? Number(startedC.start_date.slice(8, 10)) : 1;
  if (startedC && startDay > 1) {
    const [y, m] = month.split('-').map(Number);
    const daysInMonth = new Date(y, m, 0).getDate();
    const days  = daysInMonth - startDay + 1;
    const daily = fullRent * 12 / 365;
    rent = Math.round(daily * days * 100) / 100;
    prorataNote = `Пропорционален наем за ${days} дни (${String(startDay).padStart(2,'0')}.${String(m).padStart(2,'0')} – ${daysInMonth}.${String(m).padStart(2,'0')}): ${fullRent} × 12 ÷ 365 × ${days} дни`;
  }

  const rent_net  = vat_rate > 0 ? Math.round(rent / (1 + vat_rate / 100) * 100) / 100 : rent;
  const vat_amount = Math.round((rent - rent_net) * 100) / 100;
  const issued_at = new Date().toISOString().slice(0, 10);

  const addons = getAddonChargesForProperty(db, property_id, month);
  const addons_total = addons.total;
  const total        = Math.round((rent + addons_total) * 100) / 100;
  const amount       = rent_net;
  const addonsNote   = addons.items.length
    ? 'Включва: ' + addons.items.map(i => `${i.name} ${i.amount} EUR${i.kind === 'deposit' ? ' (депозит)' : '/мес'}`).join(', ')
    : null;

  const inv = {
    invoice_number, type: 'invoice',
    property_id, property_address: prop['адрес'], month,
    tenant_name:       prop['наемател'] || '',
    recipient_name:    rcp.name,
    recipient_address: rcp.address,
    recipient_eik:     rcp.eik,
    recipient_mol:     rcp.mol,
    amount, vat_rate, vat_amount, total,
    payment_type: payment_type || 'банков превод',
    tax_event_date: tax_event_date || issued_at,
    due_date:       due_date       || null,
    issued_at,
    notes: [notes, prorataNote, addonsNote].filter(Boolean).join(' | ') || null,
    issuer_owner_id: ownerId,
  };

  const { filename } = await generatePDF(inv, issuer, db.orgId);

  const r = db.prepare(`
    INSERT INTO rent_invoices
      (invoice_number, type, property_id, month, tenant_name, recipient_name,
       recipient_address, recipient_eik, recipient_mol, amount, vat_rate, vat_amount,
       total, payment_type, tax_event_date, due_date, issued_at, pdf_path, notes,
       addons_total, addons_json, issuer_owner_id)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  `).run(
    invoice_number, 'invoice', property_id, month, inv.tenant_name,
    inv.recipient_name, inv.recipient_address, inv.recipient_eik, inv.recipient_mol,
    amount, vat_rate, vat_amount, total,
    inv.payment_type, inv.tax_event_date, inv.due_date,
    issued_at, filename, inv.notes,
    addons_total, addons.items.length ? JSON.stringify(addons.items) : null, ownerId
  );

  markDepositsCharged(db, r.lastInsertRowid, addons.items);

  const tenantUser = db.prepare(`
    SELECT tenant_user_id FROM contracts
    WHERE property_id=? AND status='active' AND tenant_user_id IS NOT NULL
    ORDER BY (COALESCE(kind,'наем')='наем') DESC, created_at DESC LIMIT 1
  `).get(property_id);
  if (tenantUser?.tenant_user_id) {
    notifyTenant(db, tenantUser.tenant_user_id, {
      kind: 'invoice_new',
      title: `Нова фактура № ${invoice_number}`,
      body: `${total.toLocaleString('bg-BG', { minimumFractionDigits: 2 })} EUR за ${month}`,
      link: 'invoices', ref_type: 'invoice', ref_id: r.lastInsertRowid,
    });
  }

  if (kontrolisiAutoOn(db)) {
    const freshInv = db.prepare('SELECT * FROM rent_invoices WHERE id=?').get(r.lastInsertRowid);
    sendInvoiceToKontrolisi(db, freshInv).catch(e => console.warn('kontrolisi auto-send failed:', e.message));
  }

  // Ако наемът за месеца вече е влязъл по банка (или е отбелязан в Наематели),
  // фактурата се ражда платена — иначе стои „⏳ не" до ръчно ✓ (Себастиан, 09.2026).
  let paid = null;
  try {
    const rc = reconcileInvoices(db, { property_id, month });
    paid = rc.changes.find(c => c.id === r.lastInsertRowid && c.action === 'paid') || null;
  } catch (e) { console.warn('reconcile after rent invoice failed:', e.message); }

  return { ok: true, id: r.lastInsertRowid, invoice_number, filename, addons_total, paid };
}

// Гаранционният депозит по договор за наем не е наем: носи продукт 'депозит',
// затова не влиза в проверката за дубликат на наемната фактура и може да
// съществува в същия месец. Пази се от двойно издаване по договор — депозитът
// се плаща веднъж.
//
// ДАНЪЧНА БЕЛЕЖКА: депозитът подлежи на връщане по договора, а върнатите
// гаранции не са данъчна основа по чл.26 ал.5 ЗДДС. По подразбиране затова
// издаваме БЕЗ ДДС. С with_vat=true се начислява ставката на издателя — тогава
// при връщането на депозита е нужно кредитно известие, за да се възстанови
// начисленото ДДС.
//
// Флагът е булев нарочно: ако беше „vat_rate или undefined", липсващото поле в
// JSON тялото щеше да падне върху подразбирането и изборът „с ДДС" тихо да се
// превърне в „без ДДС".
// Пазачът за дубликат е ПО ДОГОВОР (rent_invoices.contract_id): депозитът се плаща
// веднъж за договора, а при нов наемател на същия имот пак се дължи и фактурира.
// Без разпознат договор (стар имот без запис) — по имот, само сред несвързаните.
// deposit_part — коя вноска по Чл.13 е тази фактура (1 при подписване, 2 с
// 1-вия наем, 3 с 2-рия). Без него се пази заварено поведение: една фактура за
// целия депозит на договор.
async function generateDepositInvoice(db, { property_id, contract_id, amount, with_vat = false, month, notes, payment_type, deposit_part = null }) {
  const prop = db.prepare('SELECT * FROM properties WHERE id = ?').get(property_id);
  if (!prop) return { ok: false, reason: 'no_property' };

  const contract = contract_id
    ? db.prepare('SELECT * FROM contracts WHERE id=? AND property_id=?').get(contract_id, property_id)
    : db.prepare(`
        SELECT * FROM contracts WHERE property_id=? AND status='active' AND COALESCE(kind,'наем')='наем'
        ORDER BY id DESC LIMIT 1
      `).get(property_id);
  if (contract_id && !contract) return { ok: false, reason: 'no_contract' };

  const gross = Math.round(Number(amount != null ? amount : (contract?.deposit || 0)) * 100) / 100;
  if (!(gross > 0)) return { ok: false, reason: 'no_amount' };

  // Пазачът е по (договор, вноска). При разсрочен депозит втората вноска е
  // отделна фактура и старият пазач „една на договор" би я спрял.
  const existing = contract
    ? (deposit_part
        ? db.prepare(`SELECT id, invoice_number FROM rent_invoices WHERE contract_id=? AND type='invoice' AND product='депозит' AND deposit_part=?`).get(contract.id, deposit_part)
        : db.prepare(`SELECT id, invoice_number FROM rent_invoices WHERE contract_id=? AND type='invoice' AND product='депозит' AND deposit_part IS NULL`).get(contract.id))
    : db.prepare(`SELECT id, invoice_number FROM rent_invoices WHERE property_id=? AND contract_id IS NULL AND type='invoice' AND product='депозит'`).get(property_id);
  if (existing) return { ok: false, reason: 'duplicate', id: existing.id, invoice_number: existing.invoice_number };

  let recipient = {};
  try { recipient = JSON.parse(prop.invoice_recipient || '{}'); } catch {}

  // При разсрочване редът казва коя вноска е — иначе три еднакви реда по
  // договора не се различават нито от наемателя, нито от счетоводителя.
  const PART_LABEL = { 1: '1-ва вноска (при подписване)', 2: '2-ра вноска', 3: '3-та вноска' };
  const suffix = deposit_part && PART_LABEL[deposit_part] ? ` — ${PART_LABEL[deposit_part]}` : '';
  const label = (contract?.contract_number
    ? `Гаранционен депозит по договор за наем № ${contract.contract_number}`
    : 'Гаранционен депозит по договор за наем') + suffix;

  const r = await createSimpleInvoice(db, {
    property_id,
    month: month || new Date().toISOString().slice(0, 7),
    gross,
    // undefined → createSimpleInvoice взима ставката на издателя
    vat_rate: with_vat ? undefined : 0,
    product: 'депозит',
    line_description: `${label} — ${prop['адрес'] || ''}`.trim().replace(/ —\s*$/, ''),
    payment_type: payment_type || contract?.payment_method || 'банков превод',
    tenant_name:       contract?.tenant_name || prop['наемател'] || '',
    recipient_name:    recipient.name    || contract?.tenant_name || prop['наемател'] || '',
    recipient_address: recipient.address || contract?.tenant_address || '',
    recipient_eik:     recipient.eik     || contract?.tenant_egn || '',
    recipient_mol:     recipient.mol     || contract?.tenant_mol || '',
    notes: notes || 'Депозитът подлежи на връщане при прекратяване на договора съгласно Чл.8.',
    contract_id: contract?.id || null,
  });

  // createSimpleInvoice не знае за вноските — колоната се пише след него.
  if (deposit_part) {
    try { db.prepare('UPDATE rent_invoices SET deposit_part=? WHERE id=?').run(deposit_part, r.id); } catch (_) {}
  }

  if (contract?.tenant_user_id) {
    notifyTenant(db, contract.tenant_user_id, {
      kind: 'invoice_new',
      title: `Нова фактура № ${r.invoice_number}`,
      body: `${gross.toLocaleString('bg-BG', { minimumFractionDigits: 2 })} EUR — гаранционен депозит`,
      link: 'invoices', ref_type: 'invoice', ref_id: r.id,
    });
  }

  // Депозитът може вече да е преведен (или „наем + депозит" в един превод)
  let paid = null;
  try {
    const rc = reconcileInvoices(db, { property_id });
    paid = rc.changes.find(c => c.id === r.id && c.action === 'paid') || null;
  } catch (e) { console.warn('reconcile after deposit invoice failed:', e.message); }

  return { ok: true, ...r, paid };
}

// ─── Router ────────────────────────────────────────────────────────────────
// Изпраща фактура/КИ на наемателя (Resend — Railway блокира SMTP портовете).
// Отделно от маршрута, защото активирането на договор също може да я прати.
// Връща { ok, sent_to } или { ok:false, status, error } — без да хвърля.
async function sendInvoiceEmail(db, inv, emailOverride) {
  if (!inv) return { ok: false, status: 404, error: 'Фактурата не е намерена' };
  const prop = db.prepare('SELECT email FROM properties WHERE id = ?').get(inv.property_id);
  const contract = inv.contract_id
    ? db.prepare('SELECT tenant_email FROM contracts WHERE id=?').get(inv.contract_id)
    : db.prepare("SELECT tenant_email FROM contracts WHERE property_id=? AND status='active' AND COALESCE(kind,'наем')='наем' ORDER BY id DESC LIMIT 1").get(inv.property_id);
  const toEmail = emailOverride || prop?.email || contract?.tenant_email;
  if (!toEmail) return { ok: false, status: 400, error: 'Няма email адрес' };
  let recipients;
  try { recipients = parseRecipients(toEmail); }
  catch (e) { return { ok: false, status: 400, error: e.message }; }

  const resendKey = process.env.RESEND_API_KEY;
  if (!resendKey) return { ok: false, status: 400, error: 'RESEND_API_KEY не е конфигуриран' };

  const filepath = path.join(PDF_DIR, inv.pdf_path || '');
  if (!inv.pdf_path || !fs.existsSync(filepath)) return { ok: false, status: 404, error: 'PDF не е намерен' };

  const issuer    = getIssuer(db);
  const fromEmail = process.env.RESEND_FROM_EMAIL || 'info@skycapital.pro';
  const isCN      = inv.type === 'credit_note';
  const docLabel  = isCN ? `Кредитно известие № ${inv.invoice_number}` : `Фактура № ${inv.invoice_number}`;
  const recipientName = inv.recipient_name || inv.tenant_name || '';
  // Текстът следва продукта — депозитната фактура не е „за наем"
  const product = inv.product || 'наем';
  const subjectFor = product === 'депозит' ? 'гаранционен депозит'
                   : product === 'интернет' ? `интернет услуга ${monthLabel(inv.month)}`
                   : `наем ${monthLabel(inv.month)}`;
  const bodyFor = product === 'депозит' ? 'за <strong>гаранционен депозит</strong>'
                : product === 'интернет' ? `за <strong>интернет услуга</strong> за <strong>${monthLabel(inv.month)}</strong>`
                : `за наем за <strong>${monthLabel(inv.month)}</strong>`;

  const bodyHtml = `
      <p>Уважаеми/а <strong>${recipientName}</strong>,</p>
      <p>Прилагаме <strong>${docLabel.toLowerCase()}</strong> ${bodyFor} на стойност <strong>${fmtMoney(inv.total)} €</strong>.</p>
      <p>Моля прегледайте приложения документ.</p>
      <p style="margin-top:24px;">С уважение,<br><strong>${issuer.name || 'Skyrent'}</strong></p>`;

  try {
    const pdfBase64 = fs.readFileSync(filepath).toString('base64');
    const response  = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${resendKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: `${issuer.name || 'Skyrent'} <${fromEmail}>`,
        to: recipients,
        subject: `${docLabel} — ${subjectFor}`,
        html: brandEmailHtml(bodyHtml, issuer),
        attachments: [
          { filename: `${docLabel.replace(/\s/g, '_')}.pdf`, content: pdfBase64 },
        ],
      }),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) return { ok: false, status: 500, error: result.message || 'Грешка при изпращане' };
    db.prepare("UPDATE rent_invoices SET sent_at = datetime('now') WHERE id = ?").run(inv.id);
    return { ok: true, sent_to: recipients.join(', ') };
  } catch (err) {
    return { ok: false, status: 500, error: err.message };
  }
}

module.exports = function(db) {
  const router = express.Router();

  // GET /api/invoices/counter — преглед на следващия номер за двете серии
  //   main — не-наемни фактури (1-серия, напр. 1000000062)
  //   rent — наемни фактури (нула-серия, напр. 0000000123)
  router.get('/counter', (req, res) => {
    res.json({
      main: peekNextInvoiceNumber(db, false),
      rent: peekNextInvoiceNumber(db, true),
    });
  });

  // PUT /api/invoices/counter — задава брояча, така че СЛЕДВАЩАТА фактура от серията
  // да получи зададения номер. body: { series: 'main'|'rent', next_sequential: number }
  router.put('/counter', (req, res) => {
    const isRent = req.body.series === 'rent';
    const next = Number(req.body.next_sequential);
    if (!Number.isInteger(next) || next < 1) {
      return res.status(400).json({ error: 'next_sequential трябва да е положително цяло число' });
    }
    if (next > 9999999999) {
      return res.status(400).json({ error: 'Максимум 10 цифри' });
    }
    const padded = String(next).padStart(10, '0');
    // Не позволявай номер, който вече е издаден (би създал дубликат)
    const exists = db.prepare('SELECT 1 FROM rent_invoices WHERE invoice_number=? AND issuer_owner_id IS NULL').get(padded);
    if (exists) {
      return res.status(400).json({ error: `Номер ${padded} вече е издаден. Избери по-голям.` });
    }
    // Store counter as (next - 1) so nextInvoiceNumber() will return `next`
    db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)')
      .run(counterKey(isRent), String(next - 1));
    res.json({ ok: true, series: isRent ? 'rent' : 'main', next_number: padded });
  });

  // GET list with search/sort/filter
  router.get('/', (req, res) => {
    const { month, type, q, sort = 'created_at', dir = 'desc', from, to } = req.query;
    let sql = 'SELECT * FROM rent_invoices WHERE 1=1';
    const params = [];
    if (month)  { sql += ' AND month = ?';           params.push(month); }
    if (type)   { sql += ' AND type = ?';            params.push(type); }
    if (from)   { sql += ' AND issued_at >= ?';      params.push(from); }
    if (to)     { sql += ' AND issued_at <= ?';      params.push(to); }
    if (q) {
      sql += ' AND (invoice_number LIKE ? OR recipient_name LIKE ? OR tenant_name LIKE ?)';
      params.push(`%${q}%`, `%${q}%`, `%${q}%`);
    }
    const allowedSort = ['invoice_number','issued_at','total','recipient_name','created_at'];
    const safeSortCol = allowedSort.includes(sort) ? sort : 'created_at';
    const safeDir = dir === 'asc' ? 'ASC' : 'DESC';
    sql += ` ORDER BY ${safeSortCol} ${safeDir}`;
    res.json(db.prepare(sql).all(...params));
  });

  // Ръчно маркиране като платена (банков превод / в брой). Stripe плащанията
  // се маркират от webhook-а; тях не пипаме оттук — за тях има ↩️ refund.
  router.post('/:id/mark-paid', (req, res) => {
    try {
      const inv = db.prepare('SELECT * FROM rent_invoices WHERE id=?').get(req.params.id);
      if (!inv) return res.status(404).json({ error: 'Фактурата не е намерена' });
      if (inv.type !== 'invoice') return res.status(400).json({ error: 'Само фактура може да се маркира като платена' });
      if (inv.paid_at) return res.status(400).json({ error: 'Фактурата вече е платена' });
      const method = ['bank', 'cash', 'other'].includes(req.body?.payment_method) ? req.body.payment_method : 'bank';
      const paidAt = /^\d{4}-\d{2}-\d{2}$/.test(req.body?.paid_at || '') ? req.body.paid_at + ' 12:00:00' : new Date().toISOString().slice(0, 19).replace('T', ' ');
      db.prepare('UPDATE rent_invoices SET paid_at=?, payment_method=? WHERE id=?').run(paidAt, method, inv.id);
      res.json({ ok: true, paid_at: paidAt, payment_method: method });
    } catch (err) { res.status(500).json({ error: err.message }); }
  });

  // POST /reconcile — сверява неплатените фактури за наем/депозит с банковите
  // преводи и ръчните плащания (?dry=1 → само преглед; body.month → само месецът).
  router.post('/reconcile', (req, res) => {
    if (req.user?.role === 'tenant') return res.status(403).json({ error: 'Forbidden' });
    try {
      const dry = String(req.query.dry || req.body?.dry || '') === '1';
      const month = /^\d{4}-\d{2}$/.test(req.body?.month || '') ? req.body.month : null;
      const r = db.transaction(() => reconcileInvoices(db, { month, dry }))();
      if (!r.ok) return res.status(500).json({ error: r.reason });
      res.json({ ok: true, dry, checked: r.checked, changed: r.changes.length, changes: r.changes });
    } catch (err) { res.status(500).json({ error: err.message }); }
  });

  router.post('/:id/unmark-paid', (req, res) => {
    try {
      const inv = db.prepare('SELECT * FROM rent_invoices WHERE id=?').get(req.params.id);
      if (!inv) return res.status(404).json({ error: 'Фактурата не е намерена' });
      if (!inv.paid_at) return res.status(400).json({ error: 'Фактурата не е платена' });
      if (inv.payment_method === 'stripe') return res.status(400).json({ error: 'Stripe плащане — ползвай ↩️ refund, не ръчно' });
      if (inv.bank_tx_id || inv.manual_payment_id) return res.status(400).json({ error: 'Платена по банков превод / отбелязано плащане — махни превода или плащането в Наематели, не фактурата' });
      db.prepare('UPDATE rent_invoices SET paid_at=NULL, payment_method=NULL WHERE id=?').run(inv.id);
      res.json({ ok: true });
    } catch (err) { res.status(500).json({ error: err.message }); }
  });

  // Generate invoice
  router.post('/generate', async (req, res) => {
    try {
      const { property_id, month, payment_type, notes, tax_event_date, due_date } = req.body;
      if (!property_id || !month) return res.status(400).json({ error: 'property_id и month са задължителни' });
      const iss = issuerForProperty(db, property_id);
      if (!issuerComplete(iss.issuer)) return res.status(400).json({ error: iss.ownerId ? 'Попълнете данните на собственика (Собственици → име и ЕИК/ЕГН) преди да издавате фактури от негово име.' : 'Попълнете фирмените данни (Настройки → Данни на издателя) преди да издавате фактури.', code: 'ISSUER_INCOMPLETE' });
      const r = await generateRentInvoice(db, { property_id, month, payment_type, notes, tax_event_date, due_date });
      if (!r.ok) {
        const map = {
          no_property: ['Имотът не е намерен', 404],
          not_enabled: ['Фактурирането не е включено за този имот', 400],
          duplicate:   ['Вече съществува фактура за този имот и месец', 400],
        };
        const [msg, code] = map[r.reason] || ['Грешка при генериране', 500];
        return res.status(code).json({ error: msg });
      }
      res.json({ ok: true, id: r.id, invoice_number: r.invoice_number, filename: r.filename, addons_total: r.addons_total });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Кои действащи договори имат депозит, за който още няма фактура.
  //
  // При разсрочване по Чл.13 един договор дава до ТРИ реда — по един на вноска,
  // всеки със своята сума и месец на падежа. Договор без разбивка дава един ред
  // за целия депозит, точно както досега.
  router.get('/deposit-pending', (req, res) => {
    try {
      const contracts = db.prepare(`
        SELECT c.*, p.адрес AS address
        FROM contracts c
        JOIN properties p ON p.id = c.property_id
        WHERE c.status='active' AND COALESCE(c.kind,'наем')='наем' AND c.deposit > 0
        ORDER BY c.start_date DESC
      `).all();

      const issuedWhole = db.prepare(`SELECT 1 FROM rent_invoices WHERE contract_id=? AND type='invoice' AND product='депозит' AND deposit_part IS NULL`);
      const issuedPart  = db.prepare(`SELECT 1 FROM rent_invoices WHERE contract_id=? AND type='invoice' AND product='депозит' AND deposit_part=?`);

      const rows = [];
      for (const c of contracts) {
        const sched = depositSchedule(c);
        const split = sched.length > 1 || (sched[0] && sched[0].part !== 1);
        if (!split) {
          // Заварен договор: един ред за целия депозит.
          if (issuedWhole.get(c.id)) continue;
          rows.push({
            contract_id: c.id, contract_number: c.contract_number, property_id: c.property_id,
            deposit: c.deposit, amount: c.deposit, tenant_name: c.tenant_name,
            start_date: c.start_date, address: c.address,
            deposit_part: null, part_label: null, due_month: null,
          });
          continue;
        }
        for (const s of sched) {
          if (issuedPart.get(c.id, s.part)) continue;
          rows.push({
            contract_id: c.id, contract_number: c.contract_number, property_id: c.property_id,
            deposit: c.deposit, amount: s.amount, tenant_name: c.tenant_name,
            start_date: c.start_date, address: c.address,
            deposit_part: s.part, part_label: s.label, due_month: s.month,
          });
        }
      }
      res.json({ contracts: rows });
    } catch (err) { res.status(500).json({ error: err.message }); }
  });

  // Фактура за гаранционен депозит. Без ДДС по подразбиране — депозитът е
  // връщаема гаранция, а не данъчна основа (чл.26 ал.5 ЗДДС). with_vat=true
  // начислява ставката на издателя.
  router.post('/deposit', async (req, res) => {
    try {
      const { property_id, contract_id, amount, with_vat, month, notes, payment_type, deposit_part } = req.body;
      if (!property_id) return res.status(400).json({ error: 'property_id е задължителен' });
      const iss = issuerForProperty(db, property_id);
      if (!issuerComplete(iss.issuer)) return res.status(400).json({ error: iss.ownerId ? 'Попълнете данните на собственика (Собственици → име и ЕИК/ЕГН) преди да издавате фактури от негово име.' : 'Попълнете фирмените данни (Настройки → Данни на издателя) преди да издавате фактури.', code: 'ISSUER_INCOMPLETE' });
      const r = await generateDepositInvoice(db, {
        property_id, contract_id: contract_id || null, amount, with_vat: !!with_vat, month, notes, payment_type,
        deposit_part: deposit_part ? Number(deposit_part) : null,
      });
      if (!r.ok) {
        const map = {
          no_property: ['Имотът не е намерен', 404],
          no_contract: ['Договорът не е намерен за този имот', 404],
          no_amount:   ['Няма депозит по договора — задайте сума', 400],
          duplicate:   [`Вече има фактура за депозит: ${r.invoice_number}`, 400],
        };
        const [msg, code] = map[r.reason] || ['Грешка при генериране', 500];
        return res.status(code).json({ error: msg });
      }
      res.json({ ok: true, id: r.id, invoice_number: r.invoice_number, filename: r.filename, total: r.total });
    } catch (err) { res.status(500).json({ error: err.message }); }
  });

  // Generate credit note for an existing invoice
  router.post('/:id/credit-note', async (req, res) => {
    try {
      const original = db.prepare('SELECT * FROM rent_invoices WHERE id = ?').get(req.params.id);
      if (!original) return res.status(404).json({ error: 'Фактурата не е намерена' });
      if (original.type !== 'invoice') return res.status(400).json({ error: 'Може само към фактура' });

      const { reason, notes } = req.body;
      // Кредитното известие следва издателя и серията на оригиналната фактура
      const { issuer, ownerId } = issuerForInvoice(db, original);
      const invoice_number = nextDocNumber(db, { ownerId, rent: (original.product || 'наем') === 'наем' });
      const issued_at = new Date().toISOString().slice(0, 10);

      const prop = db.prepare('SELECT адрес FROM properties WHERE id = ?').get(original.property_id);

      const inv = {
        ...original,
        invoice_number, type: 'credit_note',
        related_invoice_id:     original.id,
        related_invoice_number: original.invoice_number,
        related_invoice_date:   original.issued_at,
        credit_note_reason: reason || '',
        property_address: prop?.['адрес'] || '',
        issued_at,
        tax_event_date: issued_at,
        notes: notes || null,
      };

      const { filepath, filename } = await generatePDF(inv, issuer, db.orgId);

      const r = db.prepare(`
        INSERT INTO rent_invoices
          (invoice_number, type, related_invoice_id, credit_note_reason,
           property_id, month, tenant_name, recipient_name, recipient_address,
           recipient_eik, recipient_mol, amount, vat_rate, vat_amount, total,
           payment_type, tax_event_date, issued_at, pdf_path, notes, issuer_owner_id)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      `).run(
        invoice_number, 'credit_note', original.id, reason || null,
        original.property_id, original.month, original.tenant_name,
        original.recipient_name, original.recipient_address,
        original.recipient_eik, original.recipient_mol,
        original.amount, original.vat_rate, original.vat_amount, original.total,
        original.payment_type, issued_at, issued_at, filename, inv.notes, ownerId
      );

      // Авто-изпращане към счетоводител — best-effort, както при фактурите.
      // Без него в отчета остава приход, който вече не съществува.
      if (kontrolisiAutoOn(db)) {
        const fresh = db.prepare('SELECT * FROM rent_invoices WHERE id=?').get(r.lastInsertRowid);
        sendInvoiceToKontrolisi(db, fresh).catch(e => console.warn('kontrolisi auto-send failed:', e.message));
      }

      res.json({ ok: true, id: r.lastInsertRowid, invoice_number });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Manually trigger the autopay cron (admin-only) — for testing without
  // waiting for the next scheduled day or restarting the server.
  router.post('/run-autopay-now', async (req, res) => {
    if (req.user?.role !== 'admin') {
      return res.status(403).json({ error: 'Само администратор' });
    }
    try {
      const { runAutopayCharges } = require('../lib/autopayCron');
      const result = await runAutopayCharges(db, { forceAll: true });
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Refund a Stripe payment + auto-generate credit note
  // Admin-only (existing /api route guard already checks JWT; we add role check)
  router.post('/:id/refund', async (req, res) => {
    if (req.user?.role !== 'admin') {
      return res.status(403).json({ error: 'Само администратор може да издава refund' });
    }
    try {
      const inv = db.prepare('SELECT * FROM rent_invoices WHERE id=?').get(req.params.id);
      if (!inv) return res.status(404).json({ error: 'Фактурата не е намерена' });
      if (inv.type !== 'invoice') return res.status(400).json({ error: 'Refund може само на фактура' });
      if (!inv.paid_at) return res.status(400).json({ error: 'Фактурата не е платена' });

      const sp = db.prepare("SELECT * FROM stripe_payments WHERE invoice_id=? AND status='succeeded' ORDER BY id DESC LIMIT 1").get(inv.id);
      if (!sp || !sp.payment_intent_id) {
        return res.status(400).json({ error: 'Няма Stripe плащане свързано с тази фактура (може да е платена в брой/банков превод)' });
      }
      if (sp.status === 'refunded') return res.status(400).json({ error: 'Плащането вече е възстановено' });

      const { getStripe } = require('./payments');
      const stripe = getStripe();
      if (!stripe) return res.status(500).json({ error: 'Stripe не е конфигуриран' });

      const refund = await stripe.refunds.create({
        payment_intent: sp.payment_intent_id,
        reason: 'requested_by_customer',
        metadata: { invoice_id: String(inv.id), invoice_number: inv.invoice_number },
      });

      // Mark stripe_payment as refunded (charge.refunded webhook will also do this)
      db.prepare("UPDATE stripe_payments SET status='refunded' WHERE id=?").run(sp.id);

      // Auto-generate credit note for the full invoice
      const { issuer, ownerId } = issuerForInvoice(db, inv);
      const cn_number = nextDocNumber(db, { ownerId });
      const issued_at = new Date().toISOString().slice(0, 10);
      const prop = db.prepare('SELECT адрес FROM properties WHERE id=?').get(inv.property_id);
      const reason = req.body?.reason || `Stripe refund (${refund.id})`;

      const cn = {
        ...inv,
        invoice_number: cn_number,
        type: 'credit_note',
        related_invoice_id:     inv.id,
        related_invoice_number: inv.invoice_number,
        related_invoice_date:   inv.issued_at,
        credit_note_reason:     reason,
        property_address: prop?.['адрес'] || '',
        issued_at, tax_event_date: issued_at,
        notes: req.body?.notes || null,
      };
      const { filename } = await generatePDF(cn, issuer, db.orgId);
      const r = db.prepare(`
        INSERT INTO rent_invoices
          (invoice_number, type, related_invoice_id, credit_note_reason,
           property_id, month, tenant_name, recipient_name, recipient_address,
           recipient_eik, recipient_mol, amount, vat_rate, vat_amount, total,
           payment_type, tax_event_date, issued_at, pdf_path, notes, issuer_owner_id)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      `).run(
        cn_number, 'credit_note', inv.id, reason,
        inv.property_id, inv.month, inv.tenant_name,
        inv.recipient_name, inv.recipient_address,
        inv.recipient_eik, inv.recipient_mol,
        inv.amount, inv.vat_rate, inv.vat_amount, inv.total,
        inv.payment_type, issued_at, issued_at, filename, cn.notes, ownerId
      );

      // Авто-изпращане към счетоводител — best-effort, както при фактурите.
      if (kontrolisiAutoOn(db)) {
        const freshCn = db.prepare('SELECT * FROM rent_invoices WHERE id=?').get(r.lastInsertRowid);
        sendInvoiceToKontrolisi(db, freshCn).catch(e => console.warn('kontrolisi auto-send failed:', e.message));
      }

      res.json({
        ok: true,
        refund_id: refund.id,
        amount: refund.amount / 100,
        credit_note_id: r.lastInsertRowid,
        credit_note_number: cn_number,
      });
    } catch (err) {
      console.error('Refund error:', err.message);
      res.status(500).json({ error: err.message });
    }
  });

  // Download PDF
  router.get('/:id/pdf', (req, res) => {
    const inv = db.prepare('SELECT * FROM rent_invoices WHERE id = ?').get(req.params.id);
    if (!inv) return res.status(404).json({ error: 'Not found' });
    const filepath = path.join(PDF_DIR, inv.pdf_path);
    if (!fs.existsSync(filepath)) return res.status(404).json({ error: 'PDF не е намерен' });
    res.setHeader('Content-Type', 'application/pdf');
    fs.createReadStream(filepath).pipe(res);
  });

  // Export CSV for Controlisy / accounting
  router.get('/export/csv', (req, res) => {
    const { month, type, from, to } = req.query;
    let sql = 'SELECT * FROM rent_invoices WHERE 1=1';
    const params = [];
    if (month) { sql += ' AND month = ?'; params.push(month); }
    if (type)  { sql += ' AND type = ?';  params.push(type); }
    if (from)  { sql += ' AND issued_at >= ?'; params.push(from); }
    if (to)    { sql += ' AND issued_at <= ?'; params.push(to); }
    if (req.query.owner === 'org') sql += ' AND issuer_owner_id IS NULL';
    else if (req.query.owner) { sql += ' AND issuer_owner_id = ?'; params.push(Number(req.query.owner)); }
    sql += ' ORDER BY issued_at ASC, invoice_number ASC';

    const invoices = db.prepare(sql).all(...params);
    const issuerCache = {};
    const issuerOf = (inv) => {
      const k = inv.issuer_owner_id || 0;
      if (!issuerCache[k]) issuerCache[k] = issuerForInvoice(db, inv).issuer;
      return issuerCache[k];
    };

    const invMap = {};
    invoices.forEach(i => { invMap[i.id] = i; });

    const rows = invoices.map(inv => {
      const related = inv.related_invoice_id ? invMap[inv.related_invoice_id] || db.prepare('SELECT * FROM rent_invoices WHERE id=?').get(inv.related_invoice_id) : null;
      return toCSVRow(inv, issuerOf(inv), related);
    });

    const bom = '\uFEFF'; // UTF-8 BOM for Excel
    const csv = bom + CSV_HEADER + '\n' + rows.join('\n');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="invoices_export.csv"`);
    res.send(csv);
  });

  // ДДС по издадените документи за календарен месец (по данъчно събитие/дата
  // на издаване — не по наемния месец). Не зависи от филтрите на екрана.
  router.get('/vat-summary', (req, res) => {
    try {
      const month = String(req.query.month || '').slice(0, 7);
      const s = vatSummary(db, month);
      res.json({ ok: true, ...s, rows: String(req.query.rows || '') === '1' ? vatRows(db, month) : undefined });
    } catch (e) { res.status(400).json({ error: e.message }); }
  });

  // ─── Месечно автоматично фактуриране ────────────────────────────────────
  // Настройка + ръчно пускане/преглед. Самият крон е в server.js (07:00 дневно).
  router.get('/auto-monthly', (req, res) => {
    const s = monthlySettings(db);
    const last = db.prepare("SELECT value FROM settings WHERE key='monthly_invoicing_last_run'").get();
    res.json({ ...s, last_run: last?.value || null });
  });

  router.put('/auto-monthly', (req, res) => {
    if (req.user?.role !== 'admin') return res.status(403).json({ error: 'Forbidden' });
    try {
      const s = writeMonthlySettings(db, {
        enabled: req.body?.enabled, day: req.body?.day, send: req.body?.send,
      });
      res.json({ ok: true, ...s });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ?dry=1 → само какво би издал; иначе издава (и изпраща, ако е включено)
  router.post('/auto-monthly/run', async (req, res) => {
    if (req.user?.role !== 'admin') return res.status(403).json({ error: 'Forbidden' });
    try {
      const dry = String(req.query.dry || req.body?.dry || '') === '1';
      const month = /^\d{4}-\d{2}$/.test(req.body?.month || '') ? req.body.month : undefined;
      const r = await runMonthlyInvoicing(db, { dry, month, send: req.body?.send });
      res.json({ ok: true, ...r });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // Send invoice by email (via Resend — Railway blocks SMTP ports)
  router.post('/:id/send', async (req, res) => {
    const inv = db.prepare('SELECT * FROM rent_invoices WHERE id = ?').get(req.params.id);
    if (!inv) return res.status(404).json({ error: 'Not found' });
    const r = await sendInvoiceEmail(db, inv, req.body?.email);
    if (!r.ok) return res.status(r.status || 500).json({ error: r.error });
    res.json({ ok: true, sent_to: r.sent_to });
  });

  // Корекция на „изпратена на“. Изпращането по-горе вдига sent_at на „сега“ и
  // не води история, затова препращането на стара фактура на втори адрес трие
  // кога тя е тръгнала към наемателя. Тук датата се връща ръчно — без да се
  // пипа PDF-ът и без да се праща нищо. Тяло: { sent_at: '2026-11-01 07:00:01' }
  // или { sent_at: null } за „неизпратена“.
  router.patch('/:id/sent-at', (req, res) => {
    if (req.user?.role !== 'admin') return res.status(403).json({ error: 'Forbidden' });
    const inv = db.prepare('SELECT id, sent_at FROM rent_invoices WHERE id = ?').get(req.params.id);
    if (!inv) return res.status(404).json({ error: 'Not found' });
    const r = normalizeSentAt(req.body?.sent_at);
    if (!r.ok) return res.status(400).json({ error: r.error });
    db.prepare('UPDATE rent_invoices SET sent_at = ? WHERE id = ?').run(r.value, inv.id);
    res.json({ ok: true, sent_at: r.value, was: inv.sent_at });
  });

  // Update invoice (regenerates PDF). Accepts total (с ДДС) + vat_rate and
  // derives base/vat — consistent with generate() so VAT-rate changes don't
  // distort the gross amount.
  router.put('/:id', async (req, res) => {
    try {
      const inv = db.prepare('SELECT * FROM rent_invoices WHERE id=?').get(req.params.id);
      if (!inv) return res.status(404).json({ error: 'Not found' });
      const { total, vat_rate, notes, payment_type, tax_event_date, due_date, recipient_name, recipient_address, recipient_eik, recipient_mol, invoice_number } = req.body;
      // Смяна на номер (по желание) — с проверка за дубликат
      let newNumber = inv.invoice_number;
      if (invoice_number !== undefined && String(invoice_number).trim() && String(invoice_number).trim() !== inv.invoice_number) {
        newNumber = String(invoice_number).trim();
        const dup = db.prepare('SELECT 1 FROM rent_invoices WHERE invoice_number=? AND id<>? AND COALESCE(issuer_owner_id,0)=COALESCE(?,0)').get(newNumber, inv.id, inv.issuer_owner_id);
        if (dup) return res.status(400).json({ error: `Фактура с номер ${newNumber} вече съществува` });
      }
      const newTotal    = total    !== undefined ? Number(total)    : inv.total;
      const newVatRate  = vat_rate !== undefined ? Number(vat_rate) : (inv.vat_rate || 0);
      const newAmount   = newVatRate > 0
        ? Math.round(newTotal / (1 + newVatRate / 100) * 100) / 100
        : newTotal;
      const newVatAmt   = Math.round((newTotal - newAmount) * 100) / 100;
      db.prepare(`UPDATE rent_invoices SET
        invoice_number=?,
        amount=?, vat_rate=?, vat_amount=?, total=?,
        notes=?, payment_type=?, tax_event_date=?, due_date=?,
        recipient_name=?, recipient_address=?, recipient_eik=?, recipient_mol=?
        WHERE id=?`).run(
        newNumber,
        newAmount, newVatRate, newVatAmt, newTotal,
        notes ?? inv.notes, payment_type ?? inv.payment_type,
        tax_event_date ?? inv.tax_event_date, due_date ?? inv.due_date,
        recipient_name ?? inv.recipient_name, recipient_address ?? inv.recipient_address,
        recipient_eik ?? inv.recipient_eik, recipient_mol ?? inv.recipient_mol,
        inv.id
      );
      // Regenerate PDF
      const updated = db.prepare('SELECT * FROM rent_invoices WHERE id=?').get(inv.id);
      // Адресът на имота НЕ се пази в rent_invoices — влиза в описанието само
      // при първото генериране. Без този ред всяка редакция мълчаливо смъкваше
      // реда до голото „Наем за <месец>" и фактурата преставаше да казва кой
      // имот се наема.
      const upProp = updated.property_id
        ? db.prepare('SELECT адрес FROM properties WHERE id=?').get(updated.property_id) : null;
      updated.property_address = upProp?.['адрес'] || '';
      const { issuer } = issuerForInvoice(db, updated);
      const { filename } = await generatePDF(updated, issuer, db.orgId);
      db.prepare('UPDATE rent_invoices SET pdf_path=? WHERE id=?').run(filename, inv.id);
      res.json({ ok: true });
    } catch (err) { res.status(500).json({ error: err.message }); }
  });

  // Send to Kontrolisi (accounting email)
  router.post('/:id/send-kontrolisi', async (req, res) => {
    try {
      const inv = db.prepare('SELECT * FROM rent_invoices WHERE id=?').get(req.params.id);
      if (!inv) return res.status(404).json({ error: 'Not found' });
      const r = await sendInvoiceToKontrolisi(db, inv);
      if (!r.ok) {
        const map = { no_email: 'Kontrolisi email не е зададен в Настройки',
          no_resend: 'RESEND_API_KEY не е конфигуриран', no_pdf: 'PDF не е намерен' };
        return res.status(400).json({ error: map[r.reason] || r.reason || 'Грешка при изпращане' });
      }
      res.json({ ok: true });
    } catch (err) { res.status(500).json({ error: err.message }); }
  });

  // Delete invoice
  router.delete('/:id', (req, res) => {
    const inv = db.prepare('SELECT * FROM rent_invoices WHERE id = ?').get(req.params.id);
    if (!inv) return res.status(404).json({ error: 'Not found' });
    if (inv.pdf_path) {
      const fp = path.join(PDF_DIR, inv.pdf_path);
      if (fs.existsSync(fp)) fs.unlinkSync(fp);
    }
    db.prepare('DELETE FROM rent_invoices WHERE id = ?').run(req.params.id);
    res.json({ ok: true });
  });

  return router;
};

// Експорт за преизползване от други модули (напр. интернет webhook)
module.exports.createSimpleInvoice = createSimpleInvoice;
module.exports.generateRentInvoice = generateRentInvoice;
module.exports.sendInvoiceEmail = sendInvoiceEmail;
module.exports.generateDepositInvoice = generateDepositInvoice;
module.exports.autoInvoiceOnActivateOn = autoInvoiceOnActivateOn;
// Изнесена, за да може оформлението да се провери с истински рендер, а не
// само по числа — дълъг адрес/име трябва да се види, че не застъпва.
module.exports.generatePDF = generatePDF;
module.exports.PDF_LAYOUT  = PDF_LAYOUT;
module.exports.idLabel     = idLabel;
module.exports.buildRecipient = buildRecipient;
