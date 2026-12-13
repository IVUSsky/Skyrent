const express = require('express');
const { matchTenant } = require('../lib/tenantNameMatch');
const { rentMonthFromReason } = require('../lib/rentMonth');
const { sameCounterparty, findDuplicatePairs, sameMovementShifted, authTwins } = require('../lib/txDuplicates');
const { statementComplete, pendingAtClose, inPendingWindow, parsePending, effDate: pendingEffDate } = require('../lib/statementPending');
const { reconcileInvoices } = require('../lib/invoiceReconcile');
const { orgContext } = require('../db/db');
const multer = require('multer');
const XLSX = require('xlsx');

module.exports = function(db) {
  const router = express.Router();
  const upload = multer({ storage: multer.memoryStorage() });

  // Дедупликацията сравнява в евро-еквивалент, за да хваща едно и също
  // плащане независимо дали е заведено в BGN или EUR (BG→EUR преходът
  // прави едни и същи преводи да идват в различна валута между извлеченията).
  const DEDUP_RATE = 1.95583;
  const toEur = (amt, cur) =>
    (String(cur || 'BGN').toUpperCase() === 'BGN' ? Number(amt || 0) / DEDUP_RATE : Number(amt || 0));
  // Контрагентът НЕ е в SQL-а: двата експорта на ProBanking го пишат различно
  // („ПЕТЯ СТОЙКОВА" / „Петя Стойкова", празен / „Danaya Daneva") — сравнява се
  // нормализирано в JS (sameCounterparty), иначе всеки превод влиза два пъти.
  // Дата ↔ вальор: PDF извлечението дава вальора, xlsx експортът — „Дата и час"
  // (картовите плащания са 1–4 дни по-рано). На 13.12.2026 един xlsx внесе 72
  // вече заведени движения втори път. Затова xlsx редът пази и вальора си, а
  // проверката търси съвпадение по коя да е от двете дати, в двете посоки.
  const DEDUP_SQL =
    `SELECT t.id, t.контрагент, t.property_id FROM transactions t
       LEFT JOIN import_sessions s ON s.id = t.session_id
      WHERE (t.дата=@d OR t.вальор=@d) AND t.operation=@op
        AND ABS((CASE WHEN UPPER(COALESCE(t.currency,'BGN'))='BGN'
                      THEN t.сума/${DEDUP_RATE} ELSE t.сума END) - @eur) < 0.05
        AND (@iban IS NULL OR s.account_iban IS NULL OR s.account_iban = @iban)
      ORDER BY t.id`;
  // Точен двойник (същата дата или вальор, посока, сума, контрагент), който още
  // не е „зает" от друг ред на този импорт. Само в същата сметка.
  const findDup = (stmt, tx, iban, claimed) => {
    if (!tx.дата) return null;
    const dates = [...new Set([tx.дата, tx.вальор].filter(Boolean))];
    const eur = toEur(tx.сума, tx.currency);
    for (const d of dates) {
      const hit = stmt.all({ d, op: tx.operation || '', eur, iban: iban || null })
        .find(r => !claimed.has(r.id) && sameCounterparty(r.контрагент, tx.контрагент));
      if (hit) return hit;
    }
    return null;
  };
  const sameDay = (a, b) => [a.дата, a.вальор].filter(Boolean).some(d => d === b.дата || d === b.вальор);
  // Същото движение от ДРУГ формат на извлечението (PDF ↔ xlsx): датата е
  // изместена с до 7 дни и текстът е срязан другояче, вальор може да няма — виж
  // sameMovementShifted (lib/txDuplicates). Само в същата сметка и само срещу
  // ДРУГ импорт или друг файл от този импорт (два еднакви реда в един файл са
  // реални). Всеки стар ред покрива най-много един нов; точните съвпадения
  // заемат своите първи. 13.12.2026: PDF 01.09–13.12 внесе втори път 250 реда.
  const SHIFT_SQL =
    `SELECT t.id, t.дата, t.контрагент, t.основание, t.property_id FROM transactions t
       LEFT JOIN import_sessions s ON s.id = t.session_id
      WHERE t.operation=@op AND t.session_id IS NOT NULL AND t.session_id <> @sid
        AND t.дата BETWEEN date(@d, '-7 day') AND date(@d, '+7 day')
        AND ABS((CASE WHEN UPPER(COALESCE(t.currency,'BGN'))='BGN'
                      THEN t.сума/${DEDUP_RATE} ELSE t.сума END) - @eur) < 0.05
        AND (@iban IS NULL OR s.account_iban IS NULL OR s.account_iban = @iban)`;
  const dayNum = d => Date.parse(String(d || '').slice(0, 10)) / 864e5;
  const closest = (tx) => (a, b) => Math.abs(dayNum(a.дата) - dayNum(tx.дата)) - Math.abs(dayNum(b.дата) - dayNum(tx.дата));
  // Един импорт (преглед или запис) = един dupFinder. Правила:
  //  • два еднакви реда в ЕДИН файл са две реални плащания (две кафета, две
  //    тегления в една минута) — не се сравняват помежду си. До 13.12.2026
  //    вторият се пропускаше, защото проверката виждаше току-що записания първи:
  //    така липсваха 4 × 0,50 → 1 (01.08), 2 × 0,80 → 1 и две тегления по 400 → 1 (23.10).
  //    Изключение: „Авторизация: …" + окончателният ред на същото плащане в един
  //    файл (xlsx пази и двата) → авторизацията се пропуска (lib/txDuplicates authTwins);
  //  • всеки вече записан ред покрива най-много ЕДИН нов (claimed) — старият
  //    импорт има едното от двете еднакви плащания → новият внася само другото;
  //  • само в същата сметка (import_sessions.account_iban).
  //  claimExact(txs, ibanOf) — ПРЕДИ записа, срещу базата отпреди импорта:
  //    точните двойници (същата дата/вальор) се заемат първи;
  //  find(tx, {iban, sessionId}) — заетият точен, изместен от базата (друг импорт)
  //    или двойник от ДРУГ файл на този импорт; иначе null;
  //  remember(tx, iban, id) — редът е приет.
  const makeDupFinder = () => {
    const dupCheck = db.prepare(DEDUP_SQL);
    const shiftCheck = db.prepare(SHIFT_SQL);
    const claimed = new Set();
    const exactOf = new Map();
    let authSkip = new Set();
    const batch = [];
    return {
      claimExact(txs, ibanOf = () => null) {
        // авторизация с окончателния си ред в същия файл → пропуска се и не заема
        // ред от базата (той е за окончателния)
        authSkip = authTwins(txs);
        for (const tx of txs) {
          if (authSkip.has(tx)) continue;
          const h = findDup(dupCheck, tx, ibanOf(tx), claimed);
          if (h) { claimed.add(h.id); exactOf.set(tx, h); }
        }
      },
      find(tx, { iban = null, sessionId = null } = {}) {
        if (authSkip.has(tx)) return { id: null, контрагент: '', batch: true };
        const exact = exactOf.get(tx);
        if (exact) return exact;
        if (!tx.дата) return null;
        const eur = toEur(tx.сума, tx.currency);
        const fromDb = shiftCheck.all({ op: tx.operation || '', sid: sessionId ?? -1, d: String(tx.дата).slice(0, 10), eur, iban: iban || null })
          .filter(r => !claimed.has(r.id) && sameMovementShifted(r, tx)).sort(closest(tx))[0];
        if (fromDb) { claimed.add(fromDb.id); return fromDb; }
        const fromBatch = batch.filter(b => !b.claimed && b.file != null && tx.source_file != null && b.file !== tx.source_file &&
            (!iban || !b.iban || b.iban === iban) && b.tx.operation === tx.operation &&
            Math.abs(toEur(b.tx.сума, b.tx.currency) - eur) < 0.05 &&
            ((sameDay(b.tx, tx) && sameCounterparty(b.tx.контрагент, tx.контрагент)) || sameMovementShifted(b.tx, tx)))
          .sort((a, b) => closest(tx)(a.tx, b.tx))[0];
        if (fromBatch) { fromBatch.claimed = true; return { id: fromBatch.id ?? null, контрагент: fromBatch.tx.контрагент, batch: true }; }
        return null;
      },
      remember(tx, iban, id) { batch.push({ tx, iban: iban || null, file: tx.source_file ?? null, id }); },
    };
  };

  // ── Helper: load rules from DB ─────────────────────────────
  function loadRules() {
    try { return db.prepare('SELECT * FROM tx_rules ORDER BY id ASC').all(); }
    catch { return []; }
  }

  // ── Helper: extract merchant name from POS description ───────
  function parsePosName(основание) {
    const text = основание.replace(/\|/g, ' ').replace(/\s+/g, ' ');
    const m = text.match(/ПОС [Пп]лащане [\d,.]+ [A-Z]{3} (?:[A-Z0-9]{8} )?(.+)/i);
    if (!m) return null;
    let name = m[1].replace(/\s+(Sofia|Sofiya|GR\.|CC\s|\d{4,}|Курс|\*{3}).*$/i, '').trim();
    return name || null;
  }

  // ── Helper: categorize one row ─────────────────────────────
  // Returns { категория, property_id, scope }.
  // scope: 'personal' за заплата/договор управление/домакински разходи; иначе
  // ползва defaultScope (от account_scope_map за тази сметка).
  function categorizeRow({ operation, контрагент, основание, property_id_from_map, defaultScope = 'business' }) {
    const kontLower = контрагент.toLowerCase();
    const osnLower  = основание.toLowerCase();
    let категория  = '';
    let property_id = property_id_from_map;
    let scope = defaultScope;

    const hasRentWord = ['наем','rent','naem'].some(kw => osnLower.includes(kw));
    // „НАЕМ + ДЕПОЗИТ" в едно движение → наем (месецът да е платен); депозитът
    // се следи през фактурата за депозит, не през категорията на превода.
    const isDeposit = ['депозит','deposit','гаранция','garantion'].some(kw => kontLower.includes(kw) || osnLower.includes(kw)) && !hasRentWord;
    // Personal income keywords (Кт): заплата(и), договор за управление, ДУ, salary
    const isSalary  = ['заплата','заплати','salary','net salary','net pay'].some(kw => kontLower.includes(kw) || osnLower.includes(kw));
    const isMgmtFee = ['договор за управление','договор управление','управителски','дог. упр.','ду възнагр'].some(kw => osnLower.includes(kw) || kontLower.includes(kw));
    // Sky Capital — приходи от собствените имоти / прехвърления от Sky фирмата
    const isSkyCap  = ['sky capital','skycapital','sky кап','скай капитал','скай кап','skayrent','skyrent','sky-rent'].some(kw => kontLower.includes(kw) || osnLower.includes(kw));
    // Bulgar Capital — дивиденти на дялов фонд (от BG17FINV915010E0396846 или контрагент "БОЛГАР КАПИТАЛ")
    const isBulgar  = ['болгар капитал','bulgar capital','bg17finv915010e0396846','болгар кап','bulgar кап'].some(kw => kontLower.includes(kw) || osnLower.includes(kw));
    // Инвестиции (Дт): Trading 212, brokers, crypto exchanges → category='инвестиция'
    const isInvest  = ['trading 212','trading212','t212','revolut invest','binance','coinbase','kraken','interactive brokers','etoro','xtb','degiro'].some(kw => kontLower.includes(kw) || osnLower.includes(kw));
    // Personal expense keywords (Дт): супермаркети, аптеки, горива, ресторанти и т.н.
    const HOUSEHOLD_KW = [
      'kaufland','lidl','billa','fantastico','t-market','metro','praktis','praktiker','ikea','jumbo',
      'shell','omv','lukoil','eko ','rompetrol',
      'restorant','restaurant','mcdonalds','kfc','starbucks',
      'apteka','аптека','pharmacy',
      'h&m','zara','decathlon',
      'netflix','spotify','apple.com/bill','google',
    ];
    // Само по ЛИЧНА сметка. По фирмената карта IKEA/Практикер/Google са разходи на
    // фирмата (обзавеждане, Google Workspace на Скай) — до 12.2026 ставаха „лични".
    const isHousehold = operation === 'Дт' && defaultScope === 'personal' && HOUSEHOLD_KW.some(kw => kontLower.includes(kw) || osnLower.includes(kw));

    if (operation === 'Кт') {
      if (isDeposit) {
        категория = 'депозит_получен';
      } else if (isSalary) {
        категория = 'заплата';
        scope = 'personal';
      } else if (isMgmtFee) {
        категория = 'управление';
        scope = 'personal';
      } else if (isSkyCap) {
        категория = 'sky_capital';
        scope = 'personal';
      } else if (isBulgar) {
        категория = 'лихва_болгар';
        scope = 'personal';
      } else {
        const hasRentKw = ['наем','rent','naem'].some(kw => osnLower.includes(kw) || kontLower.includes(kw));
        if (hasRentKw || property_id !== null) {
          категория = 'наем';
        } else if (kontLower.includes('иво лазаров') || osnLower.includes('заем')) {
          категория = 'equity_inject';
        } else if (osnLower.includes('нап') || osnLower.includes('ддс')) {
          категория = 'нап_ддс';
        } else {
          категория = 'приход_друг';
        }
      }
    } else if (operation === 'Дт') {
      if (isDeposit) {
        категория = 'депозит_върнат';
      } else if (isInvest) {
        категория = 'инвестиция';
        // scope остава defaultScope — инвестиция е capital flow, не personal expense
      } else if (isSkyCap) {
        категория = 'заем_sky';
        scope = 'personal';
      } else if (isHousehold) {
        категория = 'друго_лично';
        scope = 'personal';
      } else {
        const isLoan    = ['прокредит','unicredit','уникредит','пощенска','вноска','кредит','погасяване','погасяване главница','погасяване лихва'].some(kw => kontLower.includes(kw) || osnLower.includes(kw));
        const isExpense = ['такса','застраховка','счетоводство','поддръжка','нотариус'].some(kw => kontLower.includes(kw) || osnLower.includes(kw));
        if (isLoan)         категория = 'вноска';
        else if (isExpense) категория = 'разход';
        else                категория = 'разход_друг';
      }
    } else {
      категория = 'друго';
    }

    return { категория, property_id, scope };
  }

  // ── Helper: enrich a raw transaction (categorize, apply rules, set currency, etc.)
  // rawTx must have: дата, контрагент, контрагент_iban, контрагент_bic,
  //                  основание, сума, operation
  // ctx: { tenantMap, rules, unknownSet, unknownTenants, defaultScope }
  // Returns full transaction or null to skip.
  function enrichTransaction(rawTx, ctx) {
    const { tenantMap, rules, unknownSet, unknownTenants, defaultScope = 'business', tenants = [] } = ctx;
    let { дата, контрагент, контрагент_iban = '', контрагент_bic = '',
          основание = '', сума = 0, operation = '' } = rawTx;
    if (!дата) return null;

    // POS merchant fallback if no counterparty given
    if (!контрагент && operation === 'Дт') {
      контрагент = parsePosName(основание) || '';
    }

    // Нормализирано (не само lowercase) — защитава и срещу стари, не-нормализирани
    // редове в tx_rules отпреди фикса за вътрешни интервали (вижте PATCH /category).
    const kontLower = (контрагент || '').replace(/\s+/g, ' ').trim().toLowerCase();
    const osnLower  = (основание  || '').replace(/\s+/g, ' ').trim().toLowerCase();

    // Tenant map lookup
    let property_id_from_map = null;
    for (const [key, pid] of Object.entries(tenantMap)) {
      if (kontLower.includes(key) || osnLower.includes(key)) {
        property_id_from_map = pid;
        break;
      }
    }

    let { категория, property_id, scope } = categorizeRow({ operation, контрагент, основание, property_id_from_map, defaultScope });

    let rule_id = null, validated = 1;
    for (const rule of rules) {
      const pat = rule.pattern.replace(/\s+/g, ' ').trim().toLowerCase();
      if (kontLower.includes(pat) || osnLower.includes(pat)) {
        категория = rule.категория;
        if (rule.property_id) property_id = rule.property_id;
        if (rule.scope) scope = rule.scope;
        rule_id = rule.id;
        validated = 0;
        break;
      }
    }

    // Последна инстанция: името на платеца срещу наемателите от Имоти
    // (транслитерация, без значение на регистъра и реда на думите). Иначе
    // всеки нов наемател излизаше „неплатил" до първото ръчно присвояване.
    let matched_by = null;
    if (!property_id && operation === 'Кт' && ['наем', 'приход_друг', 'депозит_получен'].includes(категория)) {
      const hit = matchTenant(контрагент, tenants) || matchTenant(основание, tenants);
      if (hit) {
        property_id = hit.property_id;
        if (категория !== 'депозит_получен') категория = 'наем';
        validated = 0; // за преглед — присвоено по име, не по правило
        matched_by = 'name';
      }
    }

    // "Неразпознати наематели" — само транзакции, за които НИТО tenantMap,
    // НИТО tx_rules успяха да присвоят имот. По-рано тази проверка ставаше
    // ПРЕДИ tx_rules цикъла и гледаше само property_id_from_map → показваше
    // дори вече разпознати (чрез правило) наематели като "неразпознати",
    // объркващо потребителя че auto-learn не работи, докато той реално работи.
    if (категория === 'наем' && !property_id && контрагент && !unknownSet.has(контрагент)) {
      unknownSet.add(контрагент);
      unknownTenants.push({ контрагент, основание });
    }

    // Валутата идва от банковата колона (rawTx.currency) — по време на прехода
    // 2026 плащанията са СМЕСЕНИ (някои в лева, някои в евро) и колоната е вярна.
    // Fallback само ако липсва: 2026+ дати → EUR, иначе BGN.
    const currency = rawTx.currency || (дата >= '2026-01-01' ? 'EUR' : 'BGN');
    // Наем: месецът ЗА който се плаща, ако основанието го казва („SEPTEMVRI 2026"
    // на 31.08 → 2026-09); иначе месецът на превода.
    const месец    = (категория === 'наем' && rentMonthFromReason(основание, дата)) || rawTx.месец || дата.slice(0, 7);

    return {
      дата, контрагент, контрагент_iban, контрагент_bic, основание,
      сума, operation, категория, property_id, месец, rule_id, validated, currency, scope,
      matched_by,
      вальор: rawTx.вальор || null,
    };
  }

  // ── Helper: parse one XLSX buffer ─────────────────────────
  function parseBuffer(buffer, tenantMap, rules, defaultScope = 'business', tenants = []) {
    const workbook = XLSX.read(buffer, { type: 'buffer', cellDates: true });
    const sheet    = workbook.Sheets[workbook.SheetNames[0]];
    const rawRows  = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' });

    // Find header row + опитай да извлечеш IBAN от header (преди header row)
    let headerRowIdx = -1;
    let accountIban  = null;
    const IBAN_RE = /(BG\d{2}[A-Z]{4}[A-Z0-9]{14,18})/;
    for (let i = 0; i < Math.min(20, rawRows.length); i++) {
      const rowText = rawRows[i].map(c => String(c || '')).join(' ');
      if (!accountIban) {
        const m = rowText.toUpperCase().replace(/\s+/g, '').match(IBAN_RE);
        if (m) accountIban = m[1];
      }
      if (rawRows[i].some(cell => String(cell).includes('Дата и час'))) {
        headerRowIdx = i;
        break;
      }
    }
    if (headerRowIdx === -1) throw new Error('Could not find header row with "Дата и час"');

    // Колоните по ИМЕ от header-а, не по фиксирана позиция. ProBanking има два
    // експорта: „по сметка" (Дата и час е кол. 0) и „Движения по сметки" — всички
    // сметки (пред датата има „Сметка - име" и „IBAN"). Вторият досега даваше
    // 0 транзакции: датата се четеше от кол. 0 (празна). Резервно — старите индекси.
    const hdr = rawRows[headerRowIdx].map(c => String(c || '').replace(/\s+/g, ' ').trim().toLowerCase());
    const findCol = (pred, from = 0) => { for (let i = from; i < hdr.length; i++) if (pred(hdr[i])) return i; return -1; };
    const cDate = findCol(h => h.includes('дата и час'));
    const cCur  = findCol(h => h === 'валута', cDate + 1);
    const cAmt  = findCol(h => h === 'сума', cDate + 1);               // първата „Сума" = във валутата на сметката
    const cOp   = findCol(h => h.startsWith('операция'));
    const cBic  = findCol(h => h === 'swift' || h === 'bic');
    const cName = findCol(h => h.includes('име на контрагента') || h === 'контрагент');
    const cIban = findCol(h => h.includes('сметка на контрагента') || h === 'iban на контрагента');
    const cOsn  = findCol(h => h.startsWith('основание'));
    const cAcct = findCol(h => h === 'iban');                           // IBAN на сметката (само при „всички сметки")
    const cVal  = findCol(h => h === 'вальор');                         // датата, с която PDF-ът пише движението
    const C = {
      date: cDate >= 0 ? cDate : 0, cur: cCur, amt: cAmt >= 0 ? cAmt : 4, op: cOp >= 0 ? cOp : 7,
      bic: cBic >= 0 ? cBic : 9, name: cName >= 0 ? cName : 10, iban: cIban >= 0 ? cIban : 11, osn: cOsn >= 0 ? cOsn : 12,
    };

    const transactions   = [];
    const unknownTenants = [];
    const unknownSet     = new Set();
    const ctx = { tenantMap, rules, unknownSet, unknownTenants, defaultScope, tenants };

    for (const row of rawRows.slice(headerRowIdx + 1)) {
      if (!row[C.date] && !row[C.amt]) continue;
      const dateRaw = String(row[C.date] || '').trim();
      if (!dateRaw) continue;
      if (cAcct >= 0 && !accountIban && row[cAcct]) accountIban = String(row[cAcct]).replace(/\s/g, '').toUpperCase();

      let дата = '';
      const dm = dateRaw.match(/(\d{2})\.(\d{2})\.(\d{4})/);
      if (dm) {
        дата = `${dm[3]}-${dm[2]}-${dm[1]}`;
      } else {
        try {
          const d = new Date(dateRaw);
          if (!isNaN(d)) дата = d.toISOString().slice(0, 10);
        } catch {}
      }
      if (!дата) continue;
      let вальор = null;
      if (cVal >= 0 && row[cVal]) {
        const v = row[cVal];
        if (v instanceof Date && !isNaN(v)) вальор = `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}-${String(v.getDate()).padStart(2, '0')}`;
        else { const vm = String(v).match(/(\d{2})\.(\d{2})\.(\d{4})/); if (vm) вальор = `${vm[3]}-${vm[2]}-${vm[1]}`; }
      }

      const суmaRaw = row[C.amt];
      const сума = typeof суmaRaw === 'number'
        ? суmaRaw
        : parseFloat(String(суmaRaw || '').replace(/\s/g, '').replace(',', '.')) || 0;

      const tx = enrichTransaction({
        дата,
        // Нормализирани (не само trim) — виж бележката в probankingPdfParser.js:
        // вариращи вътрешни интервали чупеха auto-learn съвпадението.
        контрагент:      String(row[C.name] || '').replace(/\s+/g, ' ').trim(),
        контрагент_iban: String(row[C.iban] || '').replace(/\s/g,'').toUpperCase(),
        контрагент_bic:  String(row[C.bic]  || '').trim().toUpperCase(),
        основание:       String(row[C.osn]  || '').replace(/\s+/g, ' ').trim(),
        сума,
        operation:       String(row[C.op]   || '').trim(),
        currency:        C.cur >= 0 && row[C.cur] ? String(row[C.cur]).trim().toUpperCase() : undefined,
        вальор:          вальор && вальор !== дата ? вальор : null,
      }, ctx);
      if (tx) transactions.push(tx);
    }

    return { transactions, unknownTenants, accountIban };
  }

  // ── Helper: detect bank от съдържание на PDF (sniff first 4KB на текста).
  // Връща 'probanking' | 'unicredit' | null.
  async function detectPdfBank(buffer) {
    const pdfParse = require('pdf-parse');
    try {
      // pdf-parse приема max option — но е по-просто да направим pre-parse и
      // да гледаме първите няколко KB. Само за detection.
      const d = await pdfParse(buffer);
      const head = d.text.slice(0, 4000);
      if (/PRCBBGSF|ПРОКРЕДИТ\s+БАНК/i.test(head)) return 'probanking';
      if (/UNCRBGSF|UniCredit\s+Bulbank|УниКредит\s+Булбанк/i.test(head)) return 'unicredit';
      return null;
    } catch {
      return null;
    }
  }

  // ── Helper: parse PDF (auto-detect bank). По default → ProBanking
  // за обратна съвместимост.
  async function parsePdfBuffer(buffer, tenantMap, rules, defaultScope = 'business', tenants = []) {
    const bank = await detectPdfBank(buffer);
    let rawTx, accountIban = null, openingBalance = null, closingBalance = null, accountCurrency = null;
    let periodFrom = null, periodTo = null;
    if (bank === 'unicredit') {
      const { parseUniCreditPdf } = require('../lib/unicreditPdfParser');
      const r = await parseUniCreditPdf(buffer);
      rawTx = r.transactions; accountIban = r.accountIban;
      openingBalance = r.openingBalance; closingBalance = r.closingBalance;
      accountCurrency = r.accountCurrency;
    } else {
      const { parseProBankingPdf } = require('../lib/probankingPdfParser');
      const r = await parseProBankingPdf(buffer);
      rawTx = r.transactions; accountIban = r.accountIban;
      openingBalance = r.openingBalance; closingBalance = r.closingBalance;
      accountCurrency = r.accountCurrency;
      periodFrom = r.periodFrom || null; periodTo = r.periodTo || null;
    }

    const transactions   = [];
    const unknownTenants = [];
    const unknownSet     = new Set();
    const ctx = { tenantMap, rules, unknownSet, unknownTenants, defaultScope, tenants };
    for (const r of rawTx) {
      const tx = enrichTransaction(r, ctx);
      if (tx) transactions.push(tx);
    }
    return { transactions, unknownTenants, accountIban, openingBalance, closingBalance, accountCurrency, periodFrom, periodTo };
  }

  // Чете account_scope_map от settings.
  function loadAccountScopeMap() {
    try {
      const row = db.prepare("SELECT value FROM settings WHERE key='account_scope_map'").get();
      if (!row) return {};
      const obj = JSON.parse(row.value);
      // Normalize IBAN keys to uppercase
      return Object.fromEntries(Object.entries(obj).map(([k, v]) => [String(k).toUpperCase(), v]));
    } catch { return {}; }
  }

  // Dispatch by file extension/mime. Подава defaultScope от account_scope_map.
  async function parseFile(file, tenantMap, rules, tenants = []) {
    const scopeMap = loadAccountScopeMap();
    const name = (file.originalname || '').toLowerCase();
    const mime = (file.mimetype || '').toLowerCase();
    const isPdf = name.endsWith('.pdf') || mime === 'application/pdf';

    // Първи pass — за да хванем accountIban, ползваме default scope='business'.
    // Не е big deal — keywords (заплата, household) винаги override-ват на personal.
    let result;
    if (isPdf) result = await parsePdfBuffer(file.buffer, tenantMap, rules, 'business', tenants);
    else       result = parseBuffer(file.buffer, tenantMap, rules, 'business', tenants);

    const iban = result.accountIban;
    const accountScope = iban && scopeMap[iban.toUpperCase()] ? scopeMap[iban.toUpperCase()] : null;

    // Втори pass само ако account scope е personal — пре-парсваме с този default.
    if (accountScope === 'personal') {
      const previous = { openingBalance: result.openingBalance, closingBalance: result.closingBalance, accountCurrency: result.accountCurrency,
                         periodFrom: result.periodFrom, periodTo: result.periodTo };
      if (isPdf) result = await parsePdfBuffer(file.buffer, tenantMap, rules, 'personal', tenants);
      else       result = parseBuffer(file.buffer, tenantMap, rules, 'personal', tenants);
      result.openingBalance ??= previous.openingBalance;
      result.closingBalance ??= previous.closingBalance;
      result.accountCurrency ??= previous.accountCurrency;
      result.periodFrom ??= previous.periodFrom;
      result.periodTo ??= previous.periodTo;
    }
    // Всеки ред носи сметката си — при няколко файла наведнъж /save прави
    // отделна импорт сесия за всяка сметка (иначе салдата се смесват).
    if (iban) for (const t of result.transactions) t.account_iban = iban;
    result.accountIban = iban;
    result.accountScope = accountScope || 'business';
    result.accountKnown = !!accountScope;
    return result;
  }

  // Наемателите от Имоти (активни, с име) за разпознаване по име на платеца
  function loadTenants() {
    try {
      return db.prepare("SELECT id AS property_id, наемател AS name FROM properties WHERE статус = '✅' AND наемател IS NOT NULL AND TRIM(наемател) <> ''").all();
    } catch { return []; }
  }

  // ── POST /parse (single file: xlsx или pdf) ────────────────
  router.post('/parse', upload.single('file'), orgContext, async (req, res) => {
    try {
      if (!req.file) return res.status(400).json({ error: 'No file uploaded' });

      const tenantMapRow = db.prepare("SELECT value FROM settings WHERE key='tenant_map'").get();
      let tenantMap = {};
      if (tenantMapRow) { try { tenantMap = JSON.parse(tenantMapRow.value); } catch {} }
      const normMap = Object.fromEntries(Object.entries(tenantMap).map(([k,v]) => [k.toLowerCase(), v]));

      const rules = loadRules();
      const parsed = await parseFile(req.file, normMap, rules, loadTenants());
      let { transactions, unknownTenants, accountIban, accountScope, accountKnown,
            openingBalance, closingBalance, accountCurrency, periodFrom, periodTo } = parsed;
      const dups = makeDupFinder();
      dups.claimExact(transactions, () => accountIban);
      transactions = transactions.map(tx => ({
        ...tx,
        is_duplicate: !!dups.find(tx, { iban: accountIban })
      }));
      const dupCount = transactions.filter(t => t.is_duplicate).length;
      res.json({ transactions, unknownTenants, dupCount,
                 account: { iban: accountIban, scope: accountScope, known: accountKnown,
                            openingBalance, closingBalance, currency: accountCurrency, periodFrom, periodTo } });
    } catch (err) {
      console.error('Parse error:', err);
      res.status(500).json({ error: err.message });
    }
  });

  // ── POST /parse-multi (xlsx + pdf смесено) ─────────────────
  router.post('/parse-multi', upload.array('files', 24), orgContext, async (req, res) => {
    try {
      if (!req.files || !req.files.length) return res.status(400).json({ error: 'No files uploaded' });

      const tenantMapRow = db.prepare("SELECT value FROM settings WHERE key='tenant_map'").get();
      let tenantMap = {};
      if (tenantMapRow) { try { tenantMap = JSON.parse(tenantMapRow.value); } catch {} }
      const normMap = Object.fromEntries(Object.entries(tenantMap).map(([k,v]) => [k.toLowerCase(), v]));
      const rules   = loadRules();
      const tenants = loadTenants();

      let allTx       = [];
      let allUnknown  = [];
      const errors    = [];
      const accounts  = []; // { iban, scope, known }

      for (const [fi, file] of req.files.entries()) {
        try {
          const { transactions, unknownTenants, accountIban, accountScope, accountKnown,
                  openingBalance, closingBalance, accountCurrency, periodFrom, periodTo } = await parseFile(file, normMap, rules, tenants);
          allTx      = allTx.concat(transactions.map(t => ({ ...t, source_file: `${fi}:${file.originalname}` })));
          allUnknown = allUnknown.concat(unknownTenants.filter(u => !allUnknown.some(x => x.контрагент === u.контрагент)));
          if (accountIban) {
            const info = { iban: accountIban, scope: accountScope, known: accountKnown,
                           openingBalance, closingBalance, currency: accountCurrency, periodFrom, periodTo,
                           filename: file.originalname };
            const i = accounts.findIndex(a => a.iban === accountIban);
            // Няколко файла от една сметка (xlsx + PDF, или две извлечения) →
            // пазим този с крайно салдо и най-късен край на периода: той е
            // котвата на салдото (lib/accountBalances).
            const better = (n, o) => n.closingBalance != null && n.periodTo &&
              (o.closingBalance == null || !o.periodTo || n.periodTo > o.periodTo);
            if (i < 0) accounts.push(info);
            else if (better(info, accounts[i])) accounts[i] = info;
          }
        } catch(e) {
          errors.push(`${file.originalname}: ${e.message}`);
        }
      }

      allTx.sort((a, b) => (a.дата || '').localeCompare(b.дата || ''));

      const dups = makeDupFinder();
      dups.claimExact(allTx, tx => tx.account_iban);
      allTx = allTx.map(tx => {
        const is_duplicate = !!dups.find(tx, { iban: tx.account_iban });
        if (!is_duplicate) dups.remember(tx, tx.account_iban);
        return { ...tx, is_duplicate };
      });

      const dupCount = allTx.filter(t => t.is_duplicate).length;
      res.json({ transactions: allTx, unknownTenants: allUnknown, errors, dupCount, accounts });
    } catch (err) {
      console.error('Parse-multi error:', err);
      res.status(500).json({ error: err.message });
    }
  });

  // ── POST /save ─────────────────────────────────────────────
  router.post('/save', (req, res) => {
    try {
      const { filename, transactions, account, accounts } = req.body;
      if (!transactions || !Array.isArray(transactions)) {
        return res.status(400).json({ error: 'transactions array required' });
      }

      // Една импорт сесия = една сметка. При няколко файла от различни сметки
      // (лична + фирмена наведнъж) всичко отиваше в сесията на първата сметка →
      // фирмените движения се броят в салдото на личната и изпадат от годишния
      // отчет на фирмата (13.12.2026). Групираме по сметката на реда.
      const accList = Array.isArray(accounts) && accounts.length ? accounts : (account ? [account] : []);
      const groups = new Map();
      for (const tx of transactions) {
        const key = tx.account_iban || account?.iban || '';
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(tx);
      }
      const accountFor = (key) => accList.find(a => a && a.iban && a.iban === key)
        || (groups.size === 1 ? account : null) || (key ? { iban: key } : null);

      const insertSession = db.prepare(`
        INSERT INTO import_sessions (filename, tx_count, month_from, month_to, account_iban, account_scope, opening_balance, closing_balance, account_currency, period_from, period_to)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      const insertTx = db.prepare(`
        INSERT INTO transactions (session_id, дата, контрагент, основание, сума, operation, категория, property_id, месец, validated, rule_id, currency, scope, вальор)
        VALUES (@session_id, @дата, @контрагент, @основание, @сума, @operation, @категория, @property_id, @месец, @validated, @rule_id, @currency, @scope, @вальор)
      `);

      // Проверка за дубликат (валутно-осъзната, точна + изместена — виж makeDupFinder горе)
      const dups = makeDupFinder();
      dups.claimExact(transactions, tx => accountFor(tx.account_iban || account?.iban || '')?.iban || null);

      const upsertCP = db.prepare(`
        INSERT INTO counterparties (name, iban, bic, currency)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(name) DO UPDATE SET iban=excluded.iban, bic=excluded.bic, currency=excluded.currency
      `);

      const insertExpense = db.prepare(`
        INSERT OR IGNORE INTO expense_invoices
          (filename, status, supplier_name, amount, currency, reason, property_id, expense_category, месец, payment_type, bank_tx_id, paid, paid_date, scope)
        VALUES (?, 'done', ?, ?, ?, ?, ?, ?, ?, 'банков_импорт', ?, 1, ?, ?)
      `);

      const insertPersonalIncome = db.prepare(`
        INSERT INTO personal_income (дата, тип, сума, валута, източник, бележка, bank_tx_id)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `);

      // Find existing unpaid invoice matching this bank payment (amount + currency + date within 60 days)
      const findMatchingInvoice = db.prepare(`
        SELECT id FROM expense_invoices
        WHERE ROUND(amount, 2) = ROUND(?, 2)
          AND currency = ?
          AND payment_type != 'банков_импорт'
          AND (paid = 0 OR paid IS NULL)
          AND bank_tx_id IS NULL
          AND ABS(julianday(?) - julianday(COALESCE(invoice_date, paid_date, месец || '-01'))) <= 60
        ORDER BY ABS(julianday(?) - julianday(COALESCE(invoice_date, paid_date, месец || '-01')))
        LIMIT 1
      `);
      const linkInvoice = db.prepare(`
        UPDATE expense_invoices SET paid=1, paid_date=?, bank_tx_id=?, payment_type='банков_импорт' WHERE id=?
      `);

      let saved = 0, skipped = 0, enriched = 0;
      // Стар ред без контрагент (парсерът преди #227) + същият превод с име →
      // не се вмъква втори път, а старият се допълва с името (и имота, ако няма).
      const enrichTx = db.prepare(`UPDATE transactions SET контрагент=?,
        property_id=COALESCE(property_id, ?),
        категория=CASE WHEN property_id IS NULL AND ? IS NOT NULL THEN ? ELSE категория END,
        месец=CASE WHEN property_id IS NULL AND ? IS NOT NULL THEN COALESCE(?, месец) ELSE месец END
        WHERE id=?`);

      const selectOtherSessionRows = db.prepare(`SELECT t.id, t.дата, t.вальор FROM transactions t
        JOIN import_sessions s ON s.id = t.session_id WHERE s.account_iban = ? AND t.session_id != ?`);
      const setSessionPending = db.prepare('UPDATE import_sessions SET pending_json = ? WHERE id = ?');

      const doImport = db.transaction(() => {
       const sessionIds = [];
       for (const [key, groupTx] of groups) {
        const acc = accountFor(key);
        const months     = groupTx.map(t => t.месец).filter(Boolean).sort();
        const sessionResult = insertSession.run(
          (groups.size > 1 && acc?.filename) || filename || 'upload.xlsx', groupTx.length,
          months[0] || null, months[months.length - 1] || null,
          acc?.iban || null, acc?.scope || null,
          acc?.openingBalance != null ? Number(acc.openingBalance) : null,
          acc?.closingBalance != null ? Number(acc.closingBalance) : null,
          acc?.currency || null,
          acc?.periodFrom || null, acc?.periodTo || null
        );
        const session_id    = sessionResult.lastInsertRowid;
        sessionIds.push(session_id);
        const covered = new Set(); // редове от базата, разпознати в този файл

        for (const tx of groupTx) {
          // Deduplication check
          const dup = dups.find(tx, { iban: acc?.iban || key || null, sessionId: session_id });
          if (dup) {
            if (dup.id != null) covered.add(dup.id);
            skipped++;
            if (dup.id != null && !String(dup.контрагент || '').trim() && String(tx.контрагент || '').trim()) {
              const pid = tx.property_id || null;
              enrichTx.run(tx.контрагент.trim(), pid, pid, tx.категория || null, pid, tx.месец || null, dup.id);
              enriched++;
            }
            continue;
          }

          const txScope = tx.scope || 'business';
          const txResult = insertTx.run({
            session_id,
            дата:       tx.дата       || null,
            контрагент: tx.контрагент || '',
            основание:  tx.основание  || '',
            сума:       tx.сума       || 0,
            operation:  tx.operation  || '',
            категория:  tx.категория  || '',
            property_id: tx.property_id || null,
            месец:      tx.месец      || null,
            validated:  tx.validated  != null ? tx.validated : 1,
            rule_id:    tx.rule_id    || null,
            currency:   tx.currency   || (tx.дата >= '2026-01-01' ? 'EUR' : 'BGN'),
            scope:      txScope,
            вальор:     tx.вальор     || null,
          });
          saved++;
          dups.remember(tx, acc?.iban || key || null, txResult.lastInsertRowid);

          // Auto-upsert counterparty for all Дт transactions with a name
          if (tx.operation === 'Дт' && tx.контрагент) {
            upsertCP.run(
              tx.контрагент.trim(),
              tx.контрагент_iban || '',
              tx.контрагент_bic  || '',
              tx.currency || 'EUR'
            );
          }

          // Кт personal income (заплата / договор управление / личен наем /
          // Sky Capital) → personal_income row.
          if (tx.operation === 'Кт' && txScope === 'personal') {
            let pincomeType = null;
            if (tx.категория === 'заплата')         pincomeType = 'заплата';
            else if (tx.категория === 'управление') pincomeType = 'управление';
            else if (tx.категория === 'sky_capital') pincomeType = 'sky_capital';
            else if (tx.категория === 'лихва_болгар') pincomeType = 'лихва_болгар';
            else if (tx.категория === 'наем')       pincomeType = 'друго'; // личен наем
            if (pincomeType) {
              insertPersonalIncome.run(
                tx.дата || null,
                pincomeType,
                tx.сума || 0,
                tx.currency || (tx.дата >= '2026-01-01' ? 'EUR' : 'BGN'),
                tx.контрагент || (pincomeType === 'друго' ? 'Личен наем' : ''),
                tx.основание || '',
                txResult.lastInsertRowid
              );
            }
          }

          // Дт разходи → link to existing invoice or create new expense record
          // Business: категория='разход'/'разход_друг'. Personal: scope='personal'.
          if (tx.operation === 'Дт' && (tx.категория === 'разход' || tx.категория === 'разход_друг' || txScope === 'personal')) {
            const currency = tx.currency || (tx.дата >= '2026-01-01' ? 'EUR' : 'BGN');
            const matched = txScope === 'business'
              ? findMatchingInvoice.get(tx.сума || 0, currency, tx.дата, tx.дата)
              : null;
            if (matched) {
              linkInvoice.run(tx.дата || null, txResult.lastInsertRowid, matched.id);
            } else {
              const expCat = txScope === 'personal'
                ? (tx.категория || 'друго_лично')
                : (tx.категория === 'разход' ? 'разход' : 'друго');
              insertExpense.run(
                `🏦 ${tx.контрагент || 'Банков разход'}`,
                tx.контрагент || '',
                tx.сума || 0,
                currency,
                tx.основание || '',
                tx.property_id || null,
                expCat,
                tx.месец || null,
                txResult.lastInsertRowid,
                tx.дата || null,
                txScope
              );
            }
          }
        }

        // Висящи към крайното салдо (lib/statementPending): само за пълно извлечение с период.
        if (acc?.iban && acc?.closingBalance != null && acc?.periodTo &&
            statementComplete({ opening: acc.openingBalance, closing: acc.closingBalance, rows: groupTx })) {
          const cands = selectOtherSessionRows.all(acc.iban, session_id);
          const pendingIds = pendingAtClose({ candidates: cands, covered, periodFrom: acc.periodFrom, periodTo: acc.periodTo });
          if (pendingIds.length) setSessionPending.run(JSON.stringify(pendingIds), session_id);
        }
       }
        return sessionIds;
      });

      const sessionIds = doImport();
      const session_id = sessionIds[0] || null;
      // Новите преводи „наем"/„депозит" покриват ли неплатени фактури → платени
      let reconciled = 0;
      try { reconciled = reconcileInvoices(db, {}).changes.length; } catch (e) { console.warn('reconcile after import failed:', e.message); }
      res.json({ ok: true, session_id, session_ids: sessionIds, saved, skipped, enriched, reconciled });
    } catch (err) {
      console.error('Save error:', err);
      res.status(500).json({ error: err.message });
    }
  });

  // ── GET /unmatched — наемни без property_id ────────────────
  router.get('/unmatched', (req, res) => {
    try {
      const rows = db.prepare(`
        SELECT id, дата, контрагент, основание, сума, месец
        FROM transactions
        WHERE категория = 'наем' AND (property_id IS NULL OR property_id = 0)
        ORDER BY месец DESC, дата DESC
      `).all();
      res.json(rows);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── PATCH /transactions/:id — assign property_id ───────────
  // Auto-learns, точно както PATCH /category: записва правило за платеца и го
  // прилага към останалите му транзакции без имот. Без това всяко следващо
  // извлечение показваше същия наемател като „неразпознат" и присвояването се
  // повтаряше ръчно всеки месец.
  // learn:false — за еднократен случай (някой е платил вместо друг), когато
  // не искаме бъдещите преводи на този платец да отиват към този имот.
  router.patch('/transactions/:id', (req, res) => {
    try {
      const { property_id, learn } = req.body;
      if (!property_id) return res.status(400).json({ error: 'property_id е задължителен' });
      const pid = Number(property_id);
      db.prepare('UPDATE transactions SET property_id = ? WHERE id = ?').run(pid, req.params.id);

      let rule_saved = false, affected = 0;
      const tx = db.prepare('SELECT * FROM transactions WHERE id=?').get(req.params.id);

      if (learn !== false && tx && tx.контрагент) {
        // Същата нормализация като в enrichTransaction — PDF/Excel извличането
        // дава различен брой вътрешни интервали между импортите.
        const pattern  = tx.контрагент.replace(/\s+/g, ' ').trim();
        const patLower = pattern.toLowerCase();

        // Upsert. Категорията на съществуващо правило НЕ се пипа — тук учим
        // само „кой плаща за кой имот".
        const allRules = db.prepare('SELECT id, pattern FROM tx_rules').all();
        const existing = allRules.find(r => r.pattern.replace(/\s+/g, ' ').trim().toLowerCase() === patLower);
        if (existing) {
          db.prepare('UPDATE tx_rules SET pattern=?, property_id=? WHERE id=?').run(pattern, pid, existing.id);
        } else {
          db.prepare('INSERT INTO tx_rules (pattern, категория, property_id, scope) VALUES (?,?,?,?)')
            .run(pattern, tx.категория || 'наем', pid, tx.scope || 'business');
        }
        rule_saved = true;

        // Прилага се към останалите транзакции на същия платец, които още нямат
        // имот. За разлика от /category тук НЕ пипаме validated — присвояването
        // на имот не е потвърждение на категорията.
        const others = db.prepare(
          'SELECT id, контрагент FROM transactions WHERE (property_id IS NULL OR property_id = 0) AND id != ?'
        ).all(req.params.id);
        const toUpdate = others.filter(t => t.контрагент &&
          t.контрагент.replace(/\s+/g, ' ').trim().toLowerCase().includes(patLower));
        if (toUpdate.length) {
          const upd = db.prepare('UPDATE transactions SET property_id=? WHERE id=?');
          const run = db.transaction(list => list.forEach(t => upd.run(pid, t.id)));
          run(toUpdate);
          affected = toUpdate.length;
        }
      }

      res.json({ ok: true, rule_saved, affected });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // PATCH /transactions/:id/currency — точкова корекция на валутата на ЕДНА
  // транзакция (когато банковата колона е сгрешила при конкретен превод).
  // Валутата е смесена през 2026 (преход) → коригира се поединично, не масово.
  router.patch('/transactions/:id/currency', (req, res) => {
    if (req.user?.role !== 'admin') return res.status(403).json({ error: 'Само за администратори' });
    try {
      const c = String(req.body?.currency || '').toUpperCase();
      if (c !== 'BGN' && c !== 'EUR') return res.status(400).json({ error: 'currency трябва да е BGN или EUR' });
      const r = db.prepare('UPDATE transactions SET currency=? WHERE id=?').run(c, req.params.id);
      res.json({ ok: true, changed: r.changes });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // PATCH /transactions/:id/month — поправя 'месец' (наемния период), когато се
  // разминава с датата на плащане (предплатен/закъснял наем). Формат 'YYYY-MM'.
  router.patch('/transactions/:id/month', (req, res) => {
    if (req.user?.role === 'tenant') return res.status(403).json({ error: 'Forbidden' });
    try {
      const m = req.body?.месец;
      if (!/^\d{4}-\d{2}$/.test(m || '')) return res.status(400).json({ error: 'месец трябва да е YYYY-MM' });
      const r = db.prepare('UPDATE transactions SET месец=? WHERE id=?').run(m, req.params.id);
      res.json({ ok: true, changed: r.changes });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // POST /transactions/rederive — прилага новите правила върху ВЕЧЕ импортирани
  // редове (дубликатите при повторен импорт се прескачат, така че старите редове
  // иначе остават със стария месец/категория). Пипа само каквото не е пипано на
  // ръка: (1) Кт без имот → по име на наемател; (2) „наем + депозит" → наем;
  // (3) наем с месец = месеца на превода → месецът от основанието. ?dry=1 само брои.
  router.post('/transactions/rederive', (req, res) => {
    if (req.user?.role === 'tenant') return res.status(403).json({ error: 'Forbidden' });
    try {
      const dry = String(req.query.dry || req.body?.dry || '') === '1';
      const from = /^\d{4}-\d{2}$/.test(req.body?.from || '') ? req.body.from : null;
      const tenants = loadTenants();
      const rows = db.prepare(`SELECT id, дата, контрагент, основание, категория, property_id, месец FROM transactions
                               WHERE operation='Кт' ${from ? "AND дата >= ?" : ''}`).all(...(from ? [from + '-01'] : []));
      const changes = [];
      const updName = db.prepare("UPDATE transactions SET property_id=?, категория=? WHERE id=?");
      const updCat  = db.prepare("UPDATE transactions SET категория='наем' WHERE id=?");
      const updMon  = db.prepare("UPDATE transactions SET месец=? WHERE id=?");
      for (const t of rows) {
        const osn = String(t.основание || '').toLowerCase();
        const hasRent = ['наем', 'rent', 'naem'].some(k => osn.includes(k));
        let cat = t.категория, prop = t.property_id, mon = t.месец;
        // (2) наем + депозит в едно движение → наем
        if (cat === 'депозит_получен' && hasRent) { cat = 'наем'; changes.push({ id: t.id, what: 'категория', from: t.категория, to: cat, контрагент: t.контрагент }); }
        // (1) без имот → по име на наемател (само наем/приход_друг/депозит)
        if (!prop && ['наем', 'приход_друг', 'депозит_получен'].includes(cat)) {
          const hit = matchTenant(t.контрагент, tenants) || matchTenant(t.основание, tenants);
          if (hit) { prop = hit.property_id; if (cat !== 'депозит_получен') cat = 'наем'; changes.push({ id: t.id, what: 'имот', to: hit.name, контрагент: t.контрагент, дата: t.дата }); }
        }
        // (3) месец от основанието — само ако месецът е „по подразбиране" (= месеца на превода)
        if (cat === 'наем' && (!t.месец || t.месец === String(t.дата).slice(0, 7))) {
          const m = rentMonthFromReason(t.основание, t.дата);
          if (m && m !== mon) { mon = m; changes.push({ id: t.id, what: 'месец', from: t.месец, to: m, контрагент: t.контрагент, дата: t.дата }); }
        }
        if (!dry) {
          if (prop !== t.property_id || cat !== t.категория) updName.run(prop, cat, t.id);
          else if (cat !== t.категория) updCat.run(t.id);
          if (mon !== t.месец) updMon.run(mon, t.id);
        }
      }
      let reconciled = 0;
      if (!dry && changes.length) { try { reconciled = reconcileInvoices(db, {}).changes.length; } catch (e) { console.warn('reconcile after rederive failed:', e.message); } }
      res.json({ ok: true, dry, checked: rows.length, changed: changes.length, changes, reconciled });
    } catch (err) { res.status(500).json({ error: err.message }); }
  });

  // PATCH /transactions/:id/reclassify — директна смяна на категория/месец БЕЗ да
  // създава tx_rule (за разлика от /category). За еднократни корекции напр.
  // move-in депозит таггнат като наем, без бъдещите плащания на същия наемател
  // да станат депозит. Подавай само полетата за промяна.
  router.patch('/transactions/:id/reclassify', (req, res) => {
    if (req.user?.role === 'tenant') return res.status(403).json({ error: 'Forbidden' });
    try {
      const { категория, месец, сума, currency } = req.body || {};
      if (месец != null && !/^\d{4}-\d{2}$/.test(месец)) return res.status(400).json({ error: 'месец трябва да е YYYY-MM' });
      const sets = [], vals = [];
      if (категория != null) { sets.push('категория=?'); vals.push(категория); }
      if (месец != null)     { sets.push('месец=?');     vals.push(месец); }
      if (сума != null)      { sets.push('сума=?');      vals.push(Number(сума)); }
      if (currency != null)  { sets.push('currency=?');  vals.push(currency); }
      if (!sets.length) return res.status(400).json({ error: 'нищо за промяна' });
      vals.push(req.params.id);
      const r = db.prepare('UPDATE transactions SET ' + sets.join(', ') + ' WHERE id=?').run(...vals);
      res.json({ ok: true, changed: r.changes });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── PATCH /transactions/:id/category ──────────────────────
  // Auto-learns: saves a rule and retroactively applies it to matching unvalidated transactions.
  // Personal categories (заплата, управление, друго_лично) автоматично сменят scope='personal'
  // и създават personal_income запис при income типове.
  const PERSONAL_CATS    = new Set(['заплата', 'управление', 'sky_capital', 'лихва_болгар', 'друго_лично', 'заем_sky']);
  const PERSONAL_INCOMES = new Set(['заплата', 'управление', 'sky_capital', 'лихва_болгар']);

  router.patch('/transactions/:id/category', (req, res) => {
    try {
      const { категория, property_id, scope } = req.body;
      if (!категория) return res.status(400).json({ error: 'категория е задължителна' });

      // scope override: неутрални категории (напр. 'инвестиция') съществуват и в
      // двата свята — личен T212 депозит и бизнес покупка на имот. Подаден scope
      // печели пред извода от категорията.
      const newScope = (scope === 'personal' || scope === 'business')
        ? scope
        : (PERSONAL_CATS.has(категория) ? 'personal' : 'business');

      // Update this transaction (including scope)
      db.prepare('UPDATE transactions SET категория=?, property_id=COALESCE(?,property_id), scope=?, validated=1 WHERE id=?')
        .run(категория, property_id || null, newScope, req.params.id);

      // Get the counterparty for learning + the full row for personal_income creation
      const tx = db.prepare('SELECT * FROM transactions WHERE id=?').get(req.params.id);
      let affected = 0;
      let rule_saved = false;
      let personal_income_id = null;

      // Ако е личен доход — създай или обнови personal_income
      if (tx && tx.operation === 'Кт' && PERSONAL_INCOMES.has(категория)) {
        const existing = db.prepare('SELECT id FROM personal_income WHERE bank_tx_id=?').get(tx.id);
        if (existing) {
          db.prepare('UPDATE personal_income SET тип=?, сума=?, дата=?, валута=? WHERE id=?')
            .run(категория, tx.сума, tx.дата, tx.currency || 'EUR', existing.id);
          personal_income_id = existing.id;
        } else {
          const r = db.prepare(`INSERT INTO personal_income
            (дата, тип, сума, валута, източник, бележка, bank_tx_id)
            VALUES (?,?,?,?,?,?,?)`).run(
            tx.дата, категория, tx.сума,
            tx.currency || (tx.дата >= '2026-01-01' ? 'EUR' : 'BGN'),
            tx.контрагент || '',
            tx.основание || '',
            tx.id
          );
          personal_income_id = r.lastInsertRowid;
        }
      }

      // Ако сменяме категория към личен разход — sync expense_invoices.scope
      if (tx && tx.operation === 'Дт') {
        db.prepare('UPDATE expense_invoices SET scope=? WHERE bank_tx_id=?').run(newScope, tx.id);
      }

      if (tx && tx.контрагент) {
        // Нормализирано (не само trim) — PDF/Excel извличането понякога дава
        // различен брой вътрешни интервали за едно и също име между импорти,
        // което правеше и записа, и съвпадението на правилата ненадеждни.
        // Прилагаме същата нормализация тук, за да "конвергира" и стар,
        // не-нормализиран pattern при следващо преучаване.
        const pattern = tx.контрагент.replace(/\s+/g, ' ').trim();
        const patLower = pattern.toLowerCase();

        // Upsert rule (включително scope, за auto-apply при бъдещ импорт).
        // Сравняваме в JS (не SQL LOWER()), за да improve-нем и стари редове с
        // разминаващи се интервали — таблицата е малка, няма performance проблем.
        const allRules = db.prepare('SELECT id, pattern FROM tx_rules').all();
        const existing = allRules.find(r => r.pattern.replace(/\s+/g, ' ').trim().toLowerCase() === patLower);
        if (existing) {
          db.prepare('UPDATE tx_rules SET pattern=?, категория=?, property_id=?, scope=? WHERE id=?')
            .run(pattern, категория, property_id || null, newScope, existing.id);
        } else {
          db.prepare('INSERT INTO tx_rules (pattern, категория, property_id, scope) VALUES (?,?,?,?)')
            .run(pattern, категория, property_id || null, newScope);
        }
        rule_saved = true;

        // Apply retroactively to all unvalidated transactions with same counterparty
        const unvalidated = db.prepare('SELECT id, контрагент FROM transactions WHERE validated=0 AND id != ?').all(req.params.id);
        const toUpdate = unvalidated.filter(t => t.контрагент && t.контрагент.replace(/\s+/g, ' ').trim().toLowerCase().includes(patLower));
        if (toUpdate.length) {
          const upd = db.prepare('UPDATE transactions SET категория=?, property_id=COALESCE(?,property_id), scope=?, validated=1 WHERE id=?');
          const run = db.transaction(list => list.forEach(t => upd.run(категория, property_id || null, newScope, t.id)));
          run(toUpdate);
          affected = toUpdate.length;
        }
      }

      res.json({ ok: true, rule_saved, affected, scope: newScope, personal_income_id });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── PATCH /transactions/:id/validate ──────────────────────
  router.patch('/transactions/:id/validate', (req, res) => {
    try {
      db.prepare('UPDATE transactions SET validated=1 WHERE id=?').run(req.params.id);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── POST /transactions/validate-bulk ──────────────────────
  router.post('/transactions/validate-bulk', (req, res) => {
    try {
      const { ids } = req.body;
      if (!ids || !ids.length) return res.status(400).json({ error: 'ids required' });
      const stmt = db.prepare('UPDATE transactions SET validated=1 WHERE id=?');
      const run  = db.transaction(list => list.forEach(id => stmt.run(id)));
      run(ids);
      res.json({ ok: true, count: ids.length });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── GET /pending — unvalidated (rule-matched) ──────────────
  router.get('/pending', (req, res) => {
    try {
      const rows = db.prepare(`
        SELECT t.*, r.pattern as rule_pattern
        FROM transactions t
        LEFT JOIN tx_rules r ON t.rule_id = r.id
        WHERE t.validated = 0
        ORDER BY t.дата DESC
        LIMIT 500
      `).all();
      const count = db.prepare('SELECT COUNT(*) as cnt FROM transactions WHERE validated=0').get().cnt;
      res.json({ rows, count });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Helpers — get issuer VAT rate + property VAT-exempt map
  function getIssuerVatRate() {
    const row = db.prepare("SELECT value FROM settings WHERE key='issuer'").get();
    if (!row) return 0;
    try { return Number(JSON.parse(row.value).vat_rate || 0); } catch { return 0; }
  }
  function getPropertyVatExemptMap() {
    const rows = db.prepare('SELECT id, vat_exempt FROM properties').all();
    const map = {};
    rows.forEach(p => { map[p.id] = !!p.vat_exempt; });
    return map;
  }
  function toNetRentEur(grossEur, propertyId, issuerVatRate, vatExemptMap) {
    if (!issuerVatRate || issuerVatRate <= 0) return grossEur;
    // No property → default treat as residential (exempt) to be conservative
    if (propertyId == null) return grossEur;
    const exempt = vatExemptMap[propertyId];
    if (exempt) return grossEur;
    return grossEur / (1 + issuerVatRate / 100);
  }

  // ── GET /monthly ───────────────────────────────────────────
  router.get('/monthly', (req, res) => {
    try {
      // All amounts converted to EUR (BGN / 1.95583, EUR as-is)
      const BGN_RATE = 1.95583;
      const rows = db.prepare(`
        SELECT
          месец,
          COALESCE(currency, CASE WHEN месец < '2026-01' THEN 'BGN' ELSE 'EUR' END) as currency,
          SUM(CASE WHEN категория='наем'                       THEN CASE WHEN COALESCE(currency, CASE WHEN месец < '2026-01' THEN 'BGN' ELSE 'EUR' END)='BGN' THEN сума/${BGN_RATE} ELSE сума END ELSE 0 END) as наем_total,
          SUM(CASE WHEN категория='вноска'                     THEN CASE WHEN COALESCE(currency, CASE WHEN месец < '2026-01' THEN 'BGN' ELSE 'EUR' END)='BGN' THEN сума/${BGN_RATE} ELSE сума END ELSE 0 END) as вноска_total,
          SUM(CASE WHEN категория IN ('разход','разход_друг')  THEN CASE WHEN COALESCE(currency, CASE WHEN месец < '2026-01' THEN 'BGN' ELSE 'EUR' END)='BGN' THEN сума/${BGN_RATE} ELSE сума END ELSE 0 END) as разход_total,
          SUM(CASE WHEN категория='нап_ддс'                    THEN CASE WHEN COALESCE(currency, CASE WHEN месец < '2026-01' THEN 'BGN' ELSE 'EUR' END)='BGN' THEN сума/${BGN_RATE} ELSE сума END ELSE 0 END) as нап_ддс_total,
          SUM(CASE WHEN категория='equity_inject'              THEN CASE WHEN COALESCE(currency, CASE WHEN месец < '2026-01' THEN 'BGN' ELSE 'EUR' END)='BGN' THEN сума/${BGN_RATE} ELSE сума END ELSE 0 END) as equity_total,
          SUM(CASE WHEN категория='депозит_задържан'           THEN CASE WHEN COALESCE(currency, CASE WHEN месец < '2026-01' THEN 'BGN' ELSE 'EUR' END)='BGN' THEN сума/${BGN_RATE} ELSE сума END ELSE 0 END) as задържан_депозит_total
        FROM transactions
        WHERE месец IS NOT NULL AND месец != ''
        GROUP BY месец
        ORDER BY месец DESC
      `).all();

      // Per-month NET rent (минус ДДС): извличаме всеки наем tx с property_id
      const issuerVatRate = getIssuerVatRate();
      const vatExemptMap  = getPropertyVatExemptMap();
      const rentTxs = db.prepare(`
        SELECT месец, property_id, сума, currency, дата
        FROM transactions
        WHERE категория='наем' AND месец IS NOT NULL AND месец != ''
      `).all();
      const netRentByMonth = {};
      for (const t of rentTxs) {
        const cur = t.currency || (t.месец < '2026-01' ? 'BGN' : 'EUR');
        const eur = cur === 'BGN' ? (t.сума || 0) / BGN_RATE : (t.сума || 0);
        const net = toNetRentEur(eur, t.property_id, issuerVatRate, vatExemptMap);
        netRentByMonth[t.месец] = (netRentByMonth[t.месец] || 0) + net;
      }

      // Per-month scheduled loan installments (от модул Кредити)
      const loans = db.prepare('SELECT вноска, краен, currency FROM loans').all();
      const scheduledFor = (ym) => {
        const y = Number(ym.slice(0, 4));
        return loans.reduce((s, l) => {
          if (l.краен && l.краен < y) return s;
          const cur = (l.currency || 'EUR').toUpperCase();
          const eur = cur === 'BGN' ? (l.вноска || 0) / BGN_RATE : (l.вноска || 0);
          return s + eur;
        }, 0);
      };

      res.json(rows.map(r => {
        const наем_net  = netRentByMonth[r.месец] || 0;
        const scheduled = scheduledFor(r.месец);
        return {
          месец:                    r.месец,
          наем_total:               r.наем_total               || 0, // gross (както досега, за reference)
          наем_net:                 наем_net,                         // без ДДС
          вноска_total:             r.вноска_total             || 0, // bank-only (обикн. 0)
          вноска_scheduled:         scheduled,                        // от модул Кредити
          разход_total:             r.разход_total             || 0,
          нап_ддс_total:            r.нап_ддс_total            || 0,
          equity_total:             r.equity_total             || 0,
          задържан_депозит_total:   r.задържан_депозит_total   || 0,
          // Bank-only Net (както досега)
          net: (r.наем_total || 0) + (r.задържан_депозит_total || 0) - (r.вноска_total || 0) - (r.разход_total || 0),
          // Консолидиран Нет: net rent + НАП - график - разходи (отразява реалната икономика)
          net_consolidated: наем_net + (r.задържан_депозит_total || 0) + (r.нап_ддс_total || 0) - scheduled - (r.разход_total || 0),
        };
      }));
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── GET /transactions — paginated with filters ─────────────
  router.get('/transactions', (req, res) => {
    try {
      const { месец, категория, search, validated, limit = 200, offset = 0 } = req.query;
      const where  = [];
      const params = [];
      if (месец) { where.push('месец = ?'); params.push(месец); }
      if (категория && категория !== 'all') { where.push('категория = ?'); params.push(категория); }
      if (validated === '0') { where.push('validated = 0'); }
      else if (validated === '1') { where.push('validated = 1'); }
      const whereStr = where.length ? 'WHERE ' + where.join(' AND ') : '';
      let all = db.prepare(`SELECT * FROM transactions ${whereStr} ORDER BY дата DESC, id DESC`).all(...params);

      // SQLite LIKE прави case-insensitive само за ASCII — кирилски регистър
      // (контрагент/основание почти винаги главни букви) не се разпознава.
      // Филтрираме в JS, чийто toLowerCase() коректно борави с кирилица.
      if (search) {
        const q = search.toLowerCase();
        all = all.filter(t => (t.контрагент || '').toLowerCase().includes(q) || (t.основание || '').toLowerCase().includes(q));
      }

      const total = all.length;
      const rows  = all.slice(Number(offset), Number(offset) + Number(limit));
      res.json({ rows, total });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── GET /coverage — first/last imported date + last 6 months counts ─
  router.get('/coverage', (req, res) => {
    try {
      const totals = db.prepare(`
        SELECT
          MIN(дата) as firstDate,
          MAX(дата) as lastDate,
          COUNT(*)  as count
        FROM transactions
        WHERE дата IS NOT NULL AND дата != ''
      `).get();

      const byMonth = db.prepare(`
        SELECT месец, COUNT(*) as cnt, MAX(дата) as lastDate
        FROM transactions
        WHERE месец IS NOT NULL AND месец != ''
        GROUP BY месец
        ORDER BY месец DESC
        LIMIT 6
      `).all();

      res.json({
        firstDate: totals?.firstDate || null,
        lastDate:  totals?.lastDate  || null,
        count:     totals?.count     || 0,
        byMonth:   byMonth.reverse(),
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── GET /stats — KPI aggregates ────────────────────────────
  router.get('/stats', (req, res) => {
    try {
      const BGN_RATE = 1.95583;
      const now  = new Date();
      const pad  = n => String(n).padStart(2, '0');
      const cur  = `${now.getFullYear()}-${pad(now.getMonth() + 1)}`;
      const d3   = new Date(now.getFullYear(), now.getMonth() - 2, 1);
      const m3   = `${d3.getFullYear()}-${pad(d3.getMonth() + 1)}`;
      const ytdS = `${now.getFullYear()}-01`;
      const ly   = String(now.getFullYear() - 1);

      const issuerVatRate = getIssuerVatRate();
      const vatExemptMap  = getPropertyVatExemptMap();
      const loans         = db.prepare('SELECT вноска, краен, currency FROM loans').all();

      const agg = (whereClause, params, periodMonths) => {
        // Aggregate всичко в EUR (BGN→EUR за стари записи)
        const sums = db.prepare(`
          SELECT
            COALESCE(SUM(CASE WHEN категория='наем'
              THEN CASE WHEN COALESCE(currency, CASE WHEN месец < '2026-01' THEN 'BGN' ELSE 'EUR' END)='BGN'
                THEN сума/${BGN_RATE} ELSE сума END ELSE 0 END), 0) as наем,
            COALESCE(SUM(CASE WHEN категория='вноска'
              THEN CASE WHEN COALESCE(currency, CASE WHEN месец < '2026-01' THEN 'BGN' ELSE 'EUR' END)='BGN'
                THEN сума/${BGN_RATE} ELSE сума END ELSE 0 END), 0) as вноска,
            COALESCE(SUM(CASE WHEN категория IN ('разход','разход_друг')
              THEN CASE WHEN COALESCE(currency, CASE WHEN месец < '2026-01' THEN 'BGN' ELSE 'EUR' END)='BGN'
                THEN сума/${BGN_RATE} ELSE сума END ELSE 0 END), 0) as разход,
            COALESCE(SUM(CASE WHEN категория='нап_ддс'
              THEN CASE WHEN COALESCE(currency, CASE WHEN месец < '2026-01' THEN 'BGN' ELSE 'EUR' END)='BGN'
                THEN сума/${BGN_RATE} ELSE сума END ELSE 0 END), 0) as нап_ддс,
            COUNT(*) as cnt
          FROM transactions ${whereClause}
        `).get(...params);

        // Per-tx net rent (минус ДДС) за същия филтър
        const rentTxs = db.prepare(`
          SELECT месец, property_id, сума, currency
          FROM transactions
          WHERE категория='наем' AND месец IS NOT NULL AND месец != ''
            AND ${whereClause.replace(/^WHERE /, '')}
        `).all(...params);
        let наем_net = 0;
        for (const t of rentTxs) {
          const ccy = t.currency || (t.месец < '2026-01' ? 'BGN' : 'EUR');
          const eur = ccy === 'BGN' ? (t.сума || 0) / BGN_RATE : (t.сума || 0);
          наем_net += toNetRentEur(eur, t.property_id, issuerVatRate, vatExemptMap);
        }

        // Scheduled loans за периода
        const monthsList = periodMonths || [];
        const scheduled = monthsList.reduce((s, ym) => {
          const y = Number(ym.slice(0, 4));
          return s + loans.reduce((ss, l) => {
            if (l.краен && l.краен < y) return ss;
            const ccy = (l.currency || 'EUR').toUpperCase();
            const eur = ccy === 'BGN' ? (l.вноска || 0) / BGN_RATE : (l.вноска || 0);
            return ss + eur;
          }, 0);
        }, 0);

        return {
          ...sums,
          наем_net,
          вноска_scheduled: scheduled,
          net_consolidated: наем_net + (sums.нап_ддс || 0) - scheduled - (sums.разход || 0),
        };
      };

      // Помощни за списък месеци
      const monthsBetween = (from, to) => {
        const out = [];
        const [yF, mF] = from.split('-').map(Number);
        const [yT, mT] = to.split('-').map(Number);
        let y = yF, m = mF;
        while (y < yT || (y === yT && m <= mT)) {
          out.push(`${y}-${String(m).padStart(2, '0')}`);
          m++; if (m > 12) { m = 1; y++; }
        }
        return out;
      };
      const monthsLike = (yearStr) => monthsBetween(`${yearStr}-01`, `${yearStr}-12`);

      res.json({
        currentMonth: { label: cur,                       ...agg('WHERE месец = ?',    [cur],  [cur]) },
        last3months:  { label: `${m3} → ${cur}`,          ...agg('WHERE месец >= ?',   [m3],   monthsBetween(m3, cur)) },
        ytd:          { label: `${now.getFullYear()} ГТД`, ...agg('WHERE месец >= ?', [ytdS], monthsBetween(ytdS, cur)) },
        lastYear:     { label: ly,                         ...agg('WHERE месец LIKE ?', [`${ly}-%`], monthsLike(ly)) },
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── GET /rules ─────────────────────────────────────────────
  router.get('/rules', (req, res) => {
    try {
      const rows = db.prepare('SELECT * FROM tx_rules ORDER BY id DESC').all();
      res.json(rows);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── POST /rules ────────────────────────────────────────────
  router.post('/rules', (req, res) => {
    try {
      const { pattern, категория, property_id } = req.body;
      if (!pattern || !категория) return res.status(400).json({ error: 'pattern и категория са задължителни' });
      // Avoid exact duplicate patterns
      const existing = db.prepare('SELECT id FROM tx_rules WHERE LOWER(pattern)=LOWER(?)').get(pattern);
      if (existing) {
        db.prepare('UPDATE tx_rules SET категория=?, property_id=? WHERE id=?').run(категория, property_id || null, existing.id);
        return res.json({ ok: true, id: existing.id, updated: true });
      }
      const result = db.prepare('INSERT INTO tx_rules (pattern, категория, property_id) VALUES (?,?,?)').run(pattern, категория, property_id || null);
      res.json({ ok: true, id: result.lastInsertRowid });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── DELETE /rules/:id ──────────────────────────────────────
  router.delete('/rules/:id', (req, res) => {
    try {
      db.prepare('DELETE FROM tx_rules WHERE id=?').run(req.params.id);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── GET /deposits — deposit balances per property ──────────
  router.get('/deposits', (req, res) => {
    try {
      const BGN_RATE = 1.95583;
      const toEur = `CASE WHEN t.currency='BGN' THEN t.сума/${BGN_RATE} ELSE t.сума END`;

      const summary = db.prepare(`
        SELECT
          t.property_id,
          p.адрес,
          p.наемател,
          SUM(CASE WHEN t.категория='депозит_получен'  THEN ${toEur} ELSE 0 END) as получени,
          SUM(CASE WHEN t.категория='депозит_върнат'   THEN ${toEur} ELSE 0 END) as върнати,
          SUM(CASE WHEN t.категория='депозит_задържан' THEN ${toEur} ELSE 0 END) as задържани
        FROM transactions t
        LEFT JOIN properties p ON p.id = t.property_id
        WHERE t.категория IN ('депозит_получен','депозит_върнат','депозит_задържан')
        GROUP BY t.property_id
        ORDER BY p.адрес ASC
      `).all();

      // Retained deposits by month
      const retainedByMonth = db.prepare(`
        SELECT t.месец,
          SUM(CASE WHEN t.currency='BGN' THEN t.сума/${BGN_RATE} ELSE t.сума END) as сума
        FROM transactions t
        WHERE t.категория = 'депозит_задържан' AND t.месец IS NOT NULL
        GROUP BY t.месец
        ORDER BY t.месец DESC
      `).all();

      const unlinked = db.prepare(`
        SELECT t.id, t.дата, t.контрагент, t.основание, t.сума, t.currency, t.категория, t.месец
        FROM transactions t
        WHERE t.категория IN ('депозит_получен','депозит_върнат','депозит_задържан')
          AND (t.property_id IS NULL OR t.property_id = 0)
        ORDER BY t.дата DESC
      `).all();

      const details = db.prepare(`
        SELECT t.id, t.дата, t.контрагент, t.основание, t.сума, t.currency, t.категория, t.месец,
               p.адрес, t.property_id
        FROM transactions t
        LEFT JOIN properties p ON p.id = t.property_id
        WHERE t.категория IN ('депозит_получен','депозит_върнат','депозит_задържан')
        ORDER BY t.дата DESC
      `).all();

      res.json({ summary, unlinked, details, retainedByMonth });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── POST /transactions/:id/retain-deposit ──────────────────
  router.post('/transactions/:id/retain-deposit', (req, res) => {
    try {
      const tx = db.prepare('SELECT * FROM transactions WHERE id=?').get(req.params.id);
      if (!tx) return res.status(404).json({ error: 'Транзакцията не е намерена' });
      db.prepare('UPDATE transactions SET категория=?, validated=1 WHERE id=?')
        .run('депозит_задържан', req.params.id);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // DELETE /transactions/all — clear all transactions and import sessions
  router.delete('/transactions/all', (req, res) => {
    try {
      const count = db.prepare('SELECT COUNT(*) as c FROM transactions').get().c;
      db.prepare('DELETE FROM transactions').run();
      db.prepare('DELETE FROM import_sessions').run();
      res.json({ ok: true, deleted: count });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Изтриване на транзакция с cascade на свързаните записи. keepId (по избор):
  // ръчно въведена фактура/лихва, вързана към изтривания превод, се пренасочва
  // към запазения дубликат вместо да се губи.
  function deleteTxCascade(id, keepId = null) {
    // Cascade: махни референции в personal_income
    const piRes = db.prepare('DELETE FROM personal_income WHERE bank_tx_id=?').run(id);
    let relinked = 0;
    // Фактура, платена въз основа на този превод → към запазения дубликат, иначе
    // статусът пада (reconcile ще я вдигне пак, ако друг превод я покрива)
    try {
      if (keepId) relinked += db.prepare('UPDATE rent_invoices SET bank_tx_id=? WHERE bank_tx_id=?').run(keepId, id).changes;
      else db.prepare('UPDATE rent_invoices SET paid_at=NULL, payment_method=NULL, bank_tx_id=NULL WHERE bank_tx_id=?').run(id);
    } catch (_) {}
    if (keepId) {
      // Ръчни фактури, вързани към дубликата → към запазения (ако той няма своя)
      relinked += db.prepare(`UPDATE expense_invoices SET bank_tx_id=? WHERE bank_tx_id=? AND payment_type != 'банков_импорт'
        AND NOT EXISTS (SELECT 1 FROM expense_invoices e2 WHERE e2.bank_tx_id=?)`).run(keepId, id, keepId).changes;
      try {
        relinked += db.prepare(`UPDATE bulgar_transactions SET bank_tx_id=? WHERE bank_tx_id=?
          AND NOT EXISTS (SELECT 1 FROM bulgar_transactions b2 WHERE b2.bank_tx_id=?)`).run(keepId, id, keepId).changes;
      } catch (_) {}
    }
    // Cascade: махни auto-created expense_invoices (и останалите вързани)
    const eiRes = db.prepare('DELETE FROM expense_invoices WHERE bank_tx_id=?').run(id);
    try { db.prepare('DELETE FROM bulgar_transactions WHERE bank_tx_id=?').run(id); } catch (_) {}
    // Изтрий самата транзакция
    const txRes = db.prepare('DELETE FROM transactions WHERE id=?').run(id);
    return {
      tx_deleted: txRes.changes,
      personal_income_deleted: piRes.changes,
      expense_invoices_deleted: eiRes.changes,
      relinked,
    };
  }

  // PATCH /transactions/:id/session {session_id} — премества реда в друго качване на
  // СЪЩАТА сметка. Повод (13.12.2026): второто от две еднакви тегления по 400 € (23.10)
  // беше върнато с отделно качване и проверката между качванията (dedupeAcrossImports)
  // го броеше за повторение на първото. В едно качване двата реда са две плащания.
  router.patch('/transactions/:id/session', (req, res) => {
    try {
      const tx = db.prepare(`SELECT t.id, t.session_id, s.account_iban FROM transactions t
        LEFT JOIN import_sessions s ON s.id = t.session_id WHERE t.id = ?`).get(req.params.id);
      if (!tx) return res.status(404).json({ error: 'Няма такава транзакция' });
      const to = db.prepare('SELECT id, account_iban FROM import_sessions WHERE id = ?').get(Number(req.body?.session_id));
      if (!to) return res.status(400).json({ error: 'Няма такова качване' });
      if (!tx.account_iban || to.account_iban !== tx.account_iban) {
        return res.status(400).json({ error: 'Качването е на друга сметка' });
      }
      db.prepare('UPDATE transactions SET session_id = ? WHERE id = ?').run(to.id, tx.id);
      res.json({ ok: true, id: tx.id, from: tx.session_id, to: to.id });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // PUT /sessions/:id/pending {ids} — висящите към крайното салдо на извлечение,
  // внесено преди да се пазят автоматично (виж lib/statementPending). Само редове на
  // същата сметка от други качвания, датирани в последните 7 дни на периода.
  router.put('/sessions/:id/pending', (req, res) => {
    try {
      const s = db.prepare('SELECT id, account_iban, period_from, period_to, closing_balance, pending_json FROM import_sessions WHERE id = ?').get(req.params.id);
      if (!s) return res.status(404).json({ error: 'Няма такова качване' });
      if (s.closing_balance == null || !s.period_to || !s.account_iban) {
        return res.status(400).json({ error: 'Качването няма крайно салдо и период' });
      }
      const ids = [...new Set((Array.isArray(req.body?.ids) ? req.body.ids : []).map(Number).filter(Number.isInteger))];
      const rows = ids.length ? db.prepare(`SELECT t.id, t.session_id, t.дата, t.вальор, t.operation, t.сума, s.account_iban
        FROM transactions t LEFT JOIN import_sessions s ON s.id = t.session_id
        WHERE t.id IN (${ids.map(() => '?').join(',')})`).all(...ids) : [];
      const bad = ids.filter(id => {
        const t = rows.find(r => r.id === id);
        return !t || t.account_iban !== s.account_iban || t.session_id === s.id ||
          !inPendingWindow(pendingEffDate(t), s.period_from, s.period_to);
      });
      if (bad.length) return res.status(400).json({ error: 'Тези редове не са висящи за това извлечение', ids: bad });
      db.prepare('UPDATE import_sessions SET pending_json = ? WHERE id = ?').run(ids.length ? JSON.stringify(ids) : null, s.id);
      const net = rows.reduce((a, t) => a + (t.operation === 'Кт' ? 1 : -1) * (Number(t.сума) || 0), 0);
      res.json({ ok: true, session_id: s.id, previous: parsePending(s.pending_json), pending: ids, нето: Math.round(net * 100) / 100 });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // DELETE /transactions/:id — изтрий конкретна транзакция с cascade на свързани records
  router.delete('/transactions/:id', (req, res) => {
    try {
      const id = req.params.id;
      const tx = db.prepare('SELECT id FROM transactions WHERE id=?').get(id);
      if (!tx) return res.status(404).json({ error: 'Not found' });
      const result = db.transaction(() => deleteTxCascade(id))();
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // POST /transactions/dedupe — маха дубликатите от двоен импорт на една и съща
  // банкова операция (същата дата, операция и сума, но контрагентът е записан
  // различно: празен / с име, главни / малки букви — виж lib/txDuplicates.js).
  // ?dry=1 → само списък на двойките; body.from=YYYY-MM → само от този месец.
  // Еднакво записаните двойки (наем + депозит в два превода) НЕ се пипат.
  router.post('/transactions/dedupe', (req, res) => {
    if (req.user?.role === 'tenant') return res.status(403).json({ error: 'Forbidden' });
    try {
      const dry = String(req.query.dry || req.body?.dry || '') === '1';
      const from = /^\d{4}-\d{2}$/.test(req.body?.from || '') ? req.body.from : null;
      const rows = db.prepare(`SELECT id, дата, operation, контрагент, основание, сума, currency, категория, property_id, месец
                               FROM transactions ${from ? 'WHERE дата >= ?' : ''}`).all(...(from ? [from + '-01'] : []));
      const pairs = findDuplicatePairs(rows).map(p => ({
        keep: { id: p.keep.id, контрагент: p.keep.контрагент, основание: p.keep.основание },
        drop: { id: p.drop.id, контрагент: p.drop.контрагент, основание: p.drop.основание },
        дата: p.keep.дата, operation: p.keep.operation, сума: p.keep.сума, currency: p.keep.currency,
        категория: p.keep.категория, property_id: p.keep.property_id,
      }));
      let deleted = 0, relinked = 0;
      if (!dry && pairs.length) {
        db.transaction(() => {
          for (const p of pairs) {
            const r = deleteTxCascade(p.drop.id, p.keep.id);
            deleted += r.tx_deleted; relinked += r.relinked;
          }
        })();
      }
      let reconciled = 0;
      if (!dry && deleted) { try { reconciled = reconcileInvoices(db, {}).changes.length; } catch (e) { console.warn('reconcile after dedupe failed:', e.message); } }
      res.json({ ok: true, dry, checked: rows.length, found: pairs.length, deleted, relinked, reconciled, pairs });
    } catch (err) { res.status(500).json({ error: err.message }); }
  });

  // POST /retag-2025-rent-currency — еднократен data fix.
  // 2025 'наем' Кт транзакции са записани в EUR-величина но таггнати BGN
  // (доказано: всеки имот 2025 наем ≈ EUR договор; 2026 = BGN-величина).
  // Re-tag → currency='EUR' за да не се делят при BGN→EUR конверсия.
  // ?dry=1 за preview без промяна.
  router.post('/retag-2025-rent-currency', (req, res) => {
    if (req.user?.role === 'tenant') return res.status(403).json({ error: 'Forbidden' });
    try {
      const dry = req.query.dry === '1' || req.body?.dry === true;
      const sel = db.prepare(`
        SELECT COUNT(*) AS cnt, ROUND(SUM(сума),2) AS sum_native
        FROM transactions
        WHERE категория='наем' AND operation='Кт'
          AND месец < '2026-01'
          AND UPPER(COALESCE(currency,'BGN'))='BGN'
      `).get();
      if (dry) {
        return res.json({ ok: true, dry: true, would_update: sel.cnt, sum_native: sel.sum_native });
      }
      const r = db.prepare(`
        UPDATE transactions SET currency='EUR'
        WHERE категория='наем' AND operation='Кт'
          AND месец < '2026-01'
          AND UPPER(COALESCE(currency,'BGN'))='BGN'
      `).run();
      res.json({ ok: true, updated: r.changes, sum_native: sel.sum_native });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // POST /transactions/:id/split-deposit — раздели наем+депозит транзакция.
  // Оригиналът остава 'наем' но сумата му се намалява до наемната част;
  // създава се нов запис 'депозит_получен' за депозитната част (същата дата/имот/
  // контрагент/валута/scope). Така rent графиките показват точния наем,
  // а депозитът не влиза в plIncome (получен депозит = задължение, не приход).
  // Body: { deposit_amount } (в нативната валута на транзакцията, положителна).
  // Опц. rent_amount — иначе се смята като сума − deposit_amount.
  router.post('/transactions/:id/split-deposit', (req, res) => {
    if (req.user?.role === 'tenant') return res.status(403).json({ error: 'Forbidden' });
    try {
      const tx = db.prepare('SELECT * FROM transactions WHERE id=?').get(req.params.id);
      if (!tx) return res.status(404).json({ error: 'Транзакцията не е намерена' });
      if (tx.operation !== 'Кт') return res.status(400).json({ error: 'Само за входящи (Кт) плащания' });

      const dep = Number(req.body?.deposit_amount);
      if (!(dep > 0)) return res.status(400).json({ error: 'deposit_amount трябва да е положителна' });
      const total = Math.abs(Number(tx.сума));
      const rent = req.body?.rent_amount != null ? Number(req.body.rent_amount) : (total - dep);
      if (rent < 0 || dep >= total + 0.005) {
        return res.status(400).json({ error: 'deposit_amount не може да надвишава сумата на транзакцията' });
      }

      const insertTx = db.prepare(`
        INSERT INTO transactions (session_id, дата, контрагент, основание, сума, operation, категория, property_id, месец, validated, currency, scope)
        VALUES (?, ?, ?, ?, ?, 'Кт', 'депозит_получен', ?, ?, 1, ?, ?)
      `);

      let depositTxId = null;
      const doSplit = db.transaction(() => {
        // намали оригинала до наемната част
        db.prepare('UPDATE transactions SET сума=?, категория=?, validated=1 WHERE id=?')
          .run(Number(rent.toFixed(2)), 'наем', tx.id);
        // създай депозитен запис
        const r = insertTx.run(
          tx.session_id, tx.дата, tx.контрагент || '',
          'ДЕПОЗИТ (split от #' + tx.id + '): ' + (tx.основание || ''),
          Number(dep.toFixed(2)),
          tx.property_id || null, tx.месец || null,
          tx.currency || null, tx.scope || 'business'
        );
        depositTxId = r.lastInsertRowid;
      });
      doSplit();

      res.json({ ok: true, rent_tx_id: Number(tx.id), rent_amount: Number(rent.toFixed(2)),
        deposit_tx_id: depositTxId, deposit_amount: Number(dep.toFixed(2)) });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // POST /cash-rent — bulk запис на получен КЕШ наем за избрани имоти за даден месец.
  // За имоти с rent_channel='cash' наемът не минава по банка → записва се ръчно тук.
  // За всеки имот: създава наем Кт транзакция (сума = наема на имота). Прескача,
  // ако вече има наем за този имот+месец (без дубли).
  // Body: { property_ids: [int], месец: 'YYYY-MM' }
  router.post('/cash-rent', (req, res) => {
    if (req.user?.role === 'tenant') return res.status(403).json({ error: 'Forbidden' });
    try {
      const ins = db.prepare(`INSERT INTO transactions
        (session_id, дата, контрагент, основание, сума, operation, категория, property_id, месец, validated, currency, scope)
        VALUES (NULL, ?, ?, ?, ?, 'Кт', 'наем', ?, ?, 1, ?, 'business')`);
      const existsStmt = db.prepare("SELECT id FROM transactions WHERE property_id=? AND месец=? AND категория='наем' AND operation='Кт'");
      const created = [], skipped = [];
      const recordOne = (pid, месец, сума, currency) => {
        const p = db.prepare('SELECT id, наем, наемател FROM properties WHERE id=?').get(pid);
        if (!p) { skipped.push({ property_id: pid, месец, reason: 'няма имот' }); return; }
        if (existsStmt.get(pid, месец)) { skipped.push({ property_id: pid, месец, reason: 'вече има наем' }); return; }
        const amount = сума != null ? Number(сума) : (Number(p.наем) || 0);
        const cur = currency || (месец >= '2026-01' ? 'EUR' : 'BGN');
        const r = ins.run(`${месец}-01`, p.наемател || '', `Кеш наем ${месец}`, amount, pid, месец, cur);
        created.push({ property_id: pid, месец, tx_id: r.lastInsertRowid, сума: amount, currency: cur });
      };

      const { property_ids, месец, entries } = req.body || {};

      // Режим A: explicit entries [{property_id, месец, сума, currency}]
      if (Array.isArray(entries) && entries.length) {
        for (const e of entries) {
          if (!/^\d{4}-\d{2}$/.test(e.месец || '')) { skipped.push({ ...e, reason: 'лош месец' }); continue; }
          recordOne(Number(e.property_id), e.месец, e.сума, e.currency);
        }
        return res.json({ ok: true, mode: 'entries', created, skipped });
      }

      // Режим B: property_ids + един месец (сума = наема на имота)
      if (!Array.isArray(property_ids) || !property_ids.length) return res.status(400).json({ error: 'property_ids или entries required' });
      if (!/^\d{4}-\d{2}$/.test(месец || '')) return res.status(400).json({ error: 'месец трябва да е YYYY-MM' });
      for (const pid of property_ids) recordOne(Number(pid), месец, null, null);
      res.json({ ok: true, mode: 'bulk', created, skipped });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  return router;
};
