// Skyrent DB миграции (SaaS Phase 1) — извлечени от server.js main().
// runTenantMigrations(db)  → пуска се върху ВСЯКА org база (idempotent).
// runControlMigrations(db) → control.db: organizations, users, login_audit.
const fs = require('fs');
const path = require('path');
const { seed, patchMarketVal, seedContractTemplate, seedBgContractTemplate, seedProtocolTemplate, seedInternetContractTemplates } = require('./seed');
const { relaxInvoiceNumberUnique } = require('../lib/invoiceIssuer');

function runTenantMigrations(db) {

  // Schema
  const schema = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
  db.exec(schema);

  // ВНИМАНИЕ: НЕ seed(db)/patchMarketVal(db) тук! Те сийдват имотите на
  // Sky Capital → в multi-tenant контекст биха ИЗТЕКЛИ в всяка нова org база
  // (хванато от E2E изолационния тест). Org 1 е копие на portfolio.db (данните
  // са там); новите организации започват с празна, само-структурна база.

  // Ensure columns exist (idempotent migrations)
  try { db.exec("ALTER TABLE properties ADD COLUMN тип TEXT");           console.log('Migration: added column тип'); }    catch(_) {}
  try { db.exec("ALTER TABLE properties ADD COLUMN площ REAL");          console.log('Migration: added column площ'); }   catch(_) {}
  try { db.exec("ALTER TABLE properties ADD COLUMN покупна REAL DEFAULT 0"); console.log('Migration: added column покупна'); } catch(_) {}
  try { db.exec("ALTER TABLE properties ADD COLUMN ремонт REAL DEFAULT 0");  console.log('Migration: added column ремонт'); }  catch(_) {}
  try { db.exec("ALTER TABLE expense_invoices ADD COLUMN invoice_number TEXT"); console.log('Migration: added invoice_number'); } catch(_) {}
  try { db.exec("ALTER TABLE expense_invoices ADD COLUMN invoice_date DATE");   console.log('Migration: added invoice_date');   } catch(_) {}
  try { db.exec("ALTER TABLE expense_invoices ADD COLUMN supplier_eik TEXT");   console.log('Migration: added supplier_eik');   } catch(_) {}
  try { db.exec("ALTER TABLE expense_invoices ADD COLUMN amount_no_vat REAL");  console.log('Migration: added amount_no_vat');  } catch(_) {}
  try { db.exec("ALTER TABLE expense_invoices ADD COLUMN vat_amount REAL");     console.log('Migration: added vat_amount');     } catch(_) {}
  try { db.exec("ALTER TABLE expense_invoices ADD COLUMN payment_type TEXT DEFAULT 'фактура'"); console.log('Migration: added payment_type'); } catch(_) {}
  try { db.exec("ALTER TABLE expense_invoices ADD COLUMN bank_tx_id INTEGER");  console.log('Migration: added bank_tx_id');     } catch(_) {}
  try { db.exec("ALTER TABLE expense_invoices ADD COLUMN source TEXT DEFAULT 'manual'"); console.log('Migration: added source'); } catch(_) {}

  // Property utility accounts (JSON map: {"топлофикация": "4000457500", "ток": "...", "вода": "..."})
  try { db.exec("ALTER TABLE properties ADD COLUMN utility_accounts TEXT DEFAULT '{}'"); console.log('Migration: added properties.utility_accounts'); } catch(_) {}

  // Property utility history — month-by-month consumption per property per utility
  db.exec(`CREATE TABLE IF NOT EXISTS property_utility_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    property_id INTEGER REFERENCES properties(id),
    invoice_id INTEGER REFERENCES expense_invoices(id),
    utility_type TEXT,          -- 'топлофикация', 'ток', 'вода', 'газ', 'друго'
    period TEXT,                -- 'YYYY-MM'
    amount REAL,                -- total cost (with VAT)
    currency TEXT,
    consumption_data TEXT,      -- JSON with all metrics (kWh, m³, degree days, etc.)
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(property_id, utility_type, period)
  )`);
  try { db.exec("CREATE INDEX IF NOT EXISTS idx_puh_property ON property_utility_history(property_id, utility_type, period DESC)"); } catch(_) {}

  try { db.exec("ALTER TABLE properties ADD COLUMN email TEXT");              console.log('Migration: added email'); }              catch(_) {}
  try { db.exec("ALTER TABLE properties ADD COLUMN телефон TEXT");           console.log('Migration: added телефон'); }           catch(_) {}
  try { db.exec("ALTER TABLE properties ADD COLUMN invoice_enabled INTEGER DEFAULT 0"); console.log('Migration: added invoice_enabled'); } catch(_) {}
  try { db.exec("ALTER TABLE properties ADD COLUMN invoice_recipient TEXT"); console.log('Migration: added invoice_recipient'); } catch(_) {}
  try { db.exec("ALTER TABLE properties ADD COLUMN vat_exempt INTEGER DEFAULT 0"); console.log('Migration: added properties.vat_exempt'); } catch(_) {}
  // Какво означава properties.покупна за този имот — определя знаменателя на доходността.
  //   'total'  (по подразбиране) — пълна цена на придобиване; собственият капитал е цена − дълг
  //   'equity' — вече е собственото участие (капаро + ремонт + такси); дългът НЕ се вади
  //   'market' — няма заведена цена (наследен); базата е пазарната стойност
  // Новите редове тръгват от 'total' — цена се въвежда цена. Вече заведените
  // се фиксират на 'equity', защото досега метриките ги третираха така; смяната
  // става съзнателно, заедно със сверка на самите цени, а не при деплой.
  try {
    db.exec("ALTER TABLE properties ADD COLUMN cost_basis_kind TEXT DEFAULT 'total'");
    db.exec("UPDATE properties SET cost_basis_kind = 'equity'");
    console.log('Migration: added properties.cost_basis_kind');
  } catch(_) {}
  db.exec("UPDATE properties SET cost_basis_kind = 'total' WHERE cost_basis_kind IS NULL OR cost_basis_kind = ''");
  // Заведената сума е с ДДС, което е възстановено → не е вложен капитал.
  // Важи за ново строителство от регистриран продавач; старите препродажби по
  // чл. 45 ЗДДС нямат ДДС. Ремонтът се води отделно — фактурите му носят ДДС и
  // при имот, купен без него.
  try { db.exec("ALTER TABLE properties ADD COLUMN cost_vat_recovered INTEGER DEFAULT 0"); console.log('Migration: added properties.cost_vat_recovered'); } catch(_) {}
  try { db.exec("ALTER TABLE properties ADD COLUMN reno_vat_recovered INTEGER DEFAULT 0"); console.log('Migration: added properties.reno_vat_recovered'); } catch(_) {}
  // Разходи по придобиване (МДТ, нотариус, вписване, брокер). NULL нарочно —
  // означава „не е заведено, смятай го по процента от настройките".
  try { db.exec("ALTER TABLE properties ADD COLUMN acquisition_costs REAL"); console.log('Migration: added properties.acquisition_costs'); } catch(_) {}
  // Тежест при разпределяне на общите разходи. NULL = изведи я от „тип"
  // (гараж/мазе/склад/паркомясто → 0, останалото → 1).
  try { db.exec("ALTER TABLE properties ADD COLUMN opex_share REAL"); console.log('Migration: added properties.opex_share'); } catch(_) {}
  try { db.exec("ALTER TABLE properties ADD COLUMN stripe_enabled INTEGER DEFAULT 1"); console.log('Migration: added properties.stripe_enabled'); } catch(_) {}
  db.exec("UPDATE properties SET stripe_enabled = 1 WHERE stripe_enabled IS NULL");

  try { db.exec("ALTER TABLE properties ADD COLUMN абонат_ток TEXT");  console.log('Migration: added абонат_ток');  } catch(_) {}
  try { db.exec("ALTER TABLE properties ADD COLUMN абонат_вода TEXT"); console.log('Migration: added абонат_вода'); } catch(_) {}
  try { db.exec("ALTER TABLE properties ADD COLUMN абонат_тец TEXT");  console.log('Migration: added абонат_тец');  } catch(_) {}
  try { db.exec("ALTER TABLE properties ADD COLUMN абонат_вход TEXT"); console.log('Migration: added абонат_вход'); } catch(_) {}
  try { db.exec("ALTER TABLE properties ADD COLUMN абонат_газ TEXT");  console.log('Migration: added абонат_газ');  } catch(_) {}

  // Multi-owner (Agency): собственици на имоти (агенцията управлява чужди портфейли).
  db.exec(`CREATE TABLE IF NOT EXISTS owners (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    egn_eik TEXT DEFAULT '',
    email TEXT DEFAULT '',
    phone TEXT DEFAULT '',
    iban TEXT DEFAULT '',
    notes TEXT DEFAULT '',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  try { db.exec("ALTER TABLE properties ADD COLUMN owner_id INTEGER"); console.log('Migration: added properties.owner_id'); } catch(_) {}
  // Собственикът като издател на фактури (lib/invoiceIssuer.js). Включва се
  // изрично с issues_invoices=1; без него фактурите са от организацията.
  for (const col of [
    'issues_invoices INTEGER DEFAULT 0', "vat_number TEXT DEFAULT ''", "mol TEXT DEFAULT ''",
    "address TEXT DEFAULT ''", "bic TEXT DEFAULT ''", "bank TEXT DEFAULT ''",
    'vat_rate REAL DEFAULT 0', "kontrolisi_email TEXT DEFAULT ''",
  ]) { try { db.exec('ALTER TABLE owners ADD COLUMN ' + col); } catch(_) {} }

  // Lifecycle stage + pre-construction tracking (2026-06-07)
  // lifecycle_stage values: active | listing | furnishing | renovating |
  //                        pre_construction | reserved | for_sale | inactive
  try { db.exec("ALTER TABLE properties ADD COLUMN lifecycle_stage TEXT"); console.log('Migration: added lifecycle_stage'); } catch(_) {}
  try { db.exec("ALTER TABLE properties ADD COLUMN lifecycle_eta_date DATE"); console.log('Migration: added lifecycle_eta_date'); } catch(_) {}
  try { db.exec("ALTER TABLE properties ADD COLUMN purchase_paid_amount REAL"); console.log('Migration: added purchase_paid_amount'); } catch(_) {}
  try { db.exec("ALTER TABLE properties ADD COLUMN purchase_balance_due REAL"); console.log('Migration: added purchase_balance_due'); } catch(_) {}
  try { db.exec("ALTER TABLE properties ADD COLUMN purchase_balance_due_date DATE"); console.log('Migration: added purchase_balance_due_date'); } catch(_) {}

  // data-integrity: acknowledgments + per-property rent tracking channel
  db.exec(`CREATE TABLE IF NOT EXISTS integrity_acks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    signature TEXT UNIQUE NOT NULL,
    status TEXT NOT NULL DEFAULT 'accepted',
    note TEXT,
    acked_at TEXT
  )`);
  try { db.exec("ALTER TABLE properties ADD COLUMN rent_channel TEXT DEFAULT 'this'"); console.log('Migration: added properties.rent_channel'); } catch(_) {}
  // Публичен каталог под наем
  try { db.exec("ALTER TABLE properties ADD COLUMN published INTEGER DEFAULT 0"); console.log('Migration: added properties.published'); } catch(_) {}
  try { db.exec("ALTER TABLE properties ADD COLUMN listing_desc TEXT"); console.log('Migration: added properties.listing_desc'); } catch(_) {}
  try { db.exec("ALTER TABLE properties ADD COLUMN listing_video TEXT"); console.log('Migration: added properties.listing_video'); } catch(_) {}
  // Запитвания от публичния каталог (lead-ове за наемодателя)
  try { db.exec(`CREATE TABLE IF NOT EXISTS listing_inquiries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    property_id INTEGER,
    name TEXT, email TEXT, phone TEXT, message TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    handled INTEGER DEFAULT 0
  )`); console.log('listing_inquiries table ready'); } catch(_) {}
  // Отговор на запитване направо от Skyrent (пази се, за да се вижда какво е
  // писано и кога — дотогава отговорът живееше само в пощата на наемодателя).
  try { db.exec("ALTER TABLE listing_inquiries ADD COLUMN reply_text TEXT"); console.log('Migration: added listing_inquiries.reply_text'); } catch(_) {}
  try { db.exec("ALTER TABLE listing_inquiries ADD COLUMN replied_at DATETIME"); console.log('Migration: added listing_inquiries.replied_at'); } catch(_) {}
  // Артикули (редове) от разходни фактури — за търсене „същия латекс" по-късно
  try { db.exec(`CREATE TABLE IF NOT EXISTS expense_invoice_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    invoice_id INTEGER NOT NULL REFERENCES expense_invoices(id) ON DELETE CASCADE,
    code TEXT, name TEXT NOT NULL,
    qty REAL, unit TEXT, unit_price REAL, total REAL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`); console.log('expense_invoice_items table ready'); } catch(_) {}
  console.log('integrity tables ready');

  // Default lifecycle_stage from emoji status (idempotent — only if NULL).
  // User-ът после може да override-не через UI.
  db.exec("UPDATE properties SET lifecycle_stage = 'active'    WHERE lifecycle_stage IS NULL AND статус = '✅'");
  db.exec("UPDATE properties SET lifecycle_stage = 'furnishing' WHERE lifecycle_stage IS NULL AND статус = '🔶'");
  db.exec("UPDATE properties SET lifecycle_stage = 'inactive'  WHERE lifecycle_stage IS NULL AND статус = '❌'");
  db.exec("UPDATE properties SET lifecycle_stage = 'inactive'  WHERE lifecycle_stage IS NULL");

  // Семя-ваме Симеоново 12 като pre_construction (memory:
  // project_skyrent_simeonovo_preconstruction.md — 20% deposit, 80% дължимо ~2027).
  // Idempotent: не пипа ако user-ът вече е попълнил purchase_paid_amount.
  db.exec(`
    UPDATE properties
    SET lifecycle_stage = 'pre_construction',
        lifecycle_eta_date = COALESCE(lifecycle_eta_date, '2027-12-31'),
        purchase_paid_amount = COALESCE(purchase_paid_amount,
          ROUND(0.20 * COALESCE(market_val, покупна + ремонт, 0), 2)),
        purchase_balance_due = COALESCE(purchase_balance_due,
          ROUND(0.80 * COALESCE(market_val, покупна + ремонт, 0), 2)),
        purchase_balance_due_date = COALESCE(purchase_balance_due_date, '2027-12-31')
    WHERE id IN (34, 35, 36, 37) AND purchase_paid_amount IS NULL
  `);

  try { db.exec("ALTER TABLE loans ADD COLUMN balance_date DATE"); console.log('Migration: added balance_date'); } catch(_) {}
  try { db.exec("ALTER TABLE loans ADD COLUMN paid_external INTEGER DEFAULT 0"); console.log('Migration: added loans.paid_external'); } catch(_) {}
  try { db.exec("ALTER TABLE loans ADD COLUMN paid_external_note TEXT"); console.log('Migration: added loans.paid_external_note'); } catch(_) {}
  // Set balance_date to today for loans that don't have one
  db.exec("UPDATE loans SET balance_date = date('now') WHERE balance_date IS NULL");

  try { db.exec("ALTER TABLE loans ADD COLUMN currency TEXT DEFAULT 'EUR'"); console.log('Migration: added loans.currency'); } catch(_) {}
  db.exec("UPDATE loans SET currency = 'EUR' WHERE currency IS NULL OR currency = ''");

  // Deduplicate expense_invoices from bank import (keep lowest id per bank_tx_id)
  db.exec(`
    DELETE FROM expense_invoices
    WHERE bank_tx_id IS NOT NULL
      AND id NOT IN (
        SELECT MIN(id) FROM expense_invoices WHERE bank_tx_id IS NOT NULL GROUP BY bank_tx_id
      )
  `);
  // Unique index to prevent future duplicates (partial — only for bank imports)
  try { db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_expense_bank_tx ON expense_invoices(bank_tx_id) WHERE bank_tx_id IS NOT NULL"); } catch(_) {}

  // Transactions: add validated + rule_id for smart categorization
  try { db.exec("ALTER TABLE transactions ADD COLUMN validated INTEGER DEFAULT 1"); console.log('Migration: added validated'); } catch(_) {}
  try { db.exec("ALTER TABLE transactions ADD COLUMN rule_id INTEGER");             console.log('Migration: added rule_id');   } catch(_) {}
  // Transactions: currency (BGN before 2026, EUR from 2026)
  try { db.exec("ALTER TABLE transactions ADD COLUMN currency TEXT"); console.log('Migration: added currency to transactions'); } catch(_) {}
  // Backfill currency за заварените движения — само празните, никога заведена
  // стойност. След това всеки ред има валута и резервата по дата е излишна.
  db.exec("UPDATE transactions SET currency='EUR' WHERE (currency IS NULL OR currency='') AND дата >= '2026-01-01'");
  db.exec("UPDATE transactions SET currency='BGN' WHERE currency IS NULL OR currency=''");
  // Backfill expense_invoices currency — САМО празните.
  //
  // ⚠️ Дотук тук стоеше:
  //   UPDATE ... SET currency='EUR' WHERE (currency IS NULL OR currency='BGN')
  //                                   AND месец >= '2026-01'
  // Това преправяше насила всяка фактура от 2026 г., заведена в ЛЕВА, на евро,
  // без да дели сумата — „52 200,01 лв" ставаше „52 200,01 €", тоест двойно.
  // И понеже миграциите текат при всяко стартиране, всяка ръчна поправка се
  // връщаше при следващия деплой. Точно това беше причината един и същи
  // валутен дефект да се „оправя" по няколко пъти.
  //
  // България приема еврото на 01.01.2026, но левови фактури от началото на
  // годината съществуват — преходът не е рязък. Заведена валута се уважава.
  db.exec("UPDATE expense_invoices SET currency='EUR' WHERE (currency IS NULL OR currency='') AND месец >= '2026-01'");
  db.exec("UPDATE expense_invoices SET currency='BGN' WHERE currency IS NULL OR currency=''");

  // ── Personal vs Business scope ────────────────────────────────────────
  // scope='business' (default) → имотен бизнес: ОПР, наеми, кредити, ремонти
  // scope='personal'           → личен бюджет: заплата, договор управление,
  //                              домакински разходи. НЕ влиза в Dashboard метриките.
  try { db.exec("ALTER TABLE transactions ADD COLUMN scope TEXT DEFAULT 'business'");      console.log('Migration: added transactions.scope'); }      catch(_) {}
  try { db.exec("ALTER TABLE expense_invoices ADD COLUMN scope TEXT DEFAULT 'business'"); console.log('Migration: added expense_invoices.scope'); } catch(_) {}
  try { db.exec("ALTER TABLE tx_rules ADD COLUMN scope TEXT DEFAULT 'business'");          console.log('Migration: added tx_rules.scope'); }          catch(_) {}
  try { db.exec("CREATE INDEX IF NOT EXISTS idx_transactions_scope ON transactions(scope, дата)"); } catch(_) {}
  try { db.exec("CREATE INDEX IF NOT EXISTS idx_transactions_session ON transactions(session_id)"); } catch(_) {}
  try { db.exec("CREATE INDEX IF NOT EXISTS idx_transactions_cat_op ON transactions(категория, operation)"); } catch(_) {}
  try { db.exec("CREATE INDEX IF NOT EXISTS idx_transactions_date ON transactions(дата DESC)"); } catch(_) {}
  try { db.exec("CREATE INDEX IF NOT EXISTS idx_expense_invoices_scope ON expense_invoices(scope, месец)"); } catch(_) {}
  try { db.exec("CREATE INDEX IF NOT EXISTS idx_expense_invoices_bank_tx ON expense_invoices(bank_tx_id) WHERE bank_tx_id IS NOT NULL"); } catch(_) {}
  // Account info per import session (IBAN + scope by file)
  try { db.exec("ALTER TABLE import_sessions ADD COLUMN account_iban TEXT");        console.log('Migration: added import_sessions.account_iban'); } catch(_) {}
  try { db.exec("ALTER TABLE import_sessions ADD COLUMN account_scope TEXT");       console.log('Migration: added import_sessions.account_scope'); } catch(_) {}
  try { db.exec("ALTER TABLE import_sessions ADD COLUMN opening_balance REAL");     console.log('Migration: added import_sessions.opening_balance'); } catch(_) {}
  try { db.exec("ALTER TABLE import_sessions ADD COLUMN closing_balance REAL");     console.log('Migration: added import_sessions.closing_balance'); } catch(_) {}
  try { db.exec("ALTER TABLE import_sessions ADD COLUMN account_currency TEXT");    console.log('Migration: added import_sessions.account_currency'); } catch(_) {}
  // Период на извлечението (от PDF „Период: дд.мм.гггг - дд.мм.гггг“) → котва за салдото
  try { db.exec("ALTER TABLE import_sessions ADD COLUMN period_from TEXT");         console.log('Migration: added import_sessions.period_from'); } catch(_) {}
  try { db.exec("ALTER TABLE import_sessions ADD COLUMN period_to TEXT");           console.log('Migration: added import_sessions.period_to'); } catch(_) {}
  // Висящи към крайното салдо на извлечението (lib/statementPending): JSON масив с id на транзакции.
  try { db.exec("ALTER TABLE import_sessions ADD COLUMN pending_json TEXT");        console.log('Migration: added import_sessions.pending_json'); } catch(_) {}
  // Вальор (PDF дата) до „Дата и час“ (xlsx) — картовите плащания се разминават с 1–4 дни → дубликати
  try { db.exec("ALTER TABLE transactions ADD COLUMN вальор TEXT");                 console.log('Migration: added transactions.вальор'); } catch(_) {}

  // ── Investments module: precious metals (gold, silver, platinum) ──────
  // Tables are named gold_* for historical reasons but contain a 'метал'
  // column distinguishing 'gold' | 'silver' | 'platinum'.
  db.exec(`CREATE TABLE IF NOT EXISTS gold_investments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    дата DATE NOT NULL,
    тип TEXT NOT NULL,
    количество REAL NOT NULL,
    цена_eur REAL NOT NULL,
    обща_сума REAL NOT NULL,
    доставчик TEXT DEFAULT '',
    продукт TEXT DEFAULT '',
    сертификат TEXT DEFAULT '',
    съхранение TEXT DEFAULT 'home',
    бележка TEXT DEFAULT '',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS gold_alerts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    цена_eur REAL NOT NULL,
    посока TEXT NOT NULL,
    количество_oz REAL,
    съобщение TEXT DEFAULT '',
    активна INTEGER DEFAULT 1,
    задействана INTEGER DEFAULT 0,
    задействана_на DATETIME,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS gold_price_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    дата DATETIME DEFAULT CURRENT_TIMESTAMP,
    цена_usd REAL,
    цена_eur REAL,
    промяна_24h REAL
  )`);
  // Add 'метал' column for multi-metal support (idempotent migrations)
  try { db.exec("ALTER TABLE gold_investments ADD COLUMN метал TEXT DEFAULT 'gold'");   console.log('Migration: added gold_investments.метал'); }   catch(_) {}
  try { db.exec("ALTER TABLE gold_investments ADD COLUMN source_expense_id INTEGER"); console.log('Migration: added gold_investments.source_expense_id'); } catch(_) {}
  try { db.exec("CREATE INDEX IF NOT EXISTS idx_gold_inv_expense ON gold_investments(source_expense_id)"); } catch(_) {}
  try { db.exec("ALTER TABLE gold_alerts ADD COLUMN метал TEXT DEFAULT 'gold'");        console.log('Migration: added gold_alerts.метал'); }         catch(_) {}
  try { db.exec("ALTER TABLE gold_price_history ADD COLUMN метал TEXT DEFAULT 'gold'"); console.log('Migration: added gold_price_history.метал'); } catch(_) {}
  try { db.exec("CREATE INDEX IF NOT EXISTS idx_gold_price_date ON gold_price_history(метал, дата DESC)"); } catch(_) {}
  db.exec(`CREATE TABLE IF NOT EXISTS investment_reports (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    месец TEXT,
    тип TEXT,
    съдържание TEXT,
    данни TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  try { db.exec("ALTER TABLE investment_reports ADD COLUMN метал TEXT DEFAULT 'all'"); console.log('Migration: added investment_reports.метал'); } catch(_) {}

  // AI Market Agent — daily signals from news + price analysis
  db.exec(`CREATE TABLE IF NOT EXISTS agent_signals (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    дата DATETIME DEFAULT CURRENT_TIMESTAMP,
    метал TEXT NOT NULL,
    сигнал TEXT NOT NULL,
    уверенност INTEGER,
    обоснование TEXT,
    новини_json TEXT,
    цена_eur REAL,
    действие_препоръка TEXT,
    email_sent INTEGER DEFAULT 0
  )`);
  try { db.exec("CREATE INDEX IF NOT EXISTS idx_agent_signals_metal_date ON agent_signals(метал, дата DESC)"); } catch(_) {}

  // Trading 212 portfolio snapshots — daily history for charting net wealth.
  db.exec(`CREATE TABLE IF NOT EXISTS t212_snapshots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    дата DATETIME DEFAULT CURRENT_TIMESTAMP,
    валута TEXT,
    кеш_общо REAL,
    кеш_свободен REAL,
    блокиран REAL,
    инвестирано REAL,
    текуща_стойност REAL,
    печалба REAL,
    печалба_pct REAL,
    брой_позиции INTEGER,
    позиции_json TEXT
  )`);
  try { db.exec("CREATE INDEX IF NOT EXISTS idx_t212_snapshots_date ON t212_snapshots(дата DESC)"); } catch(_) {}

  // Net Wealth daily snapshots (имоти equity + metals + T212 NAV → общо)
  db.exec(`CREATE TABLE IF NOT EXISTS wealth_snapshots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    дата DATETIME DEFAULT CURRENT_TIMESTAMP,
    общо REAL,
    имоти_equity REAL,
    имоти_asset REAL,
    имоти_debt REAL,
    имоти_брой INTEGER,
    злато REAL,
    сребро REAL,
    t212 REAL,
    разпределение_json TEXT
  )`);
  try { db.exec("CREATE INDEX IF NOT EXISTS idx_wealth_snapshots_date ON wealth_snapshots(дата DESC)"); } catch(_) {}
  try { db.exec("ALTER TABLE wealth_snapshots ADD COLUMN болгар REAL DEFAULT 0"); console.log('Migration: added wealth_snapshots.болгар'); } catch(_) {}

  // Net Wealth goals — точкови цели с дата (например "€500K до 31.12.2026")
  db.exec(`CREATE TABLE IF NOT EXISTS wealth_goals (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    име TEXT NOT NULL,
    цел_сума REAL NOT NULL,
    цел_дата DATE NOT NULL,
    бележка TEXT,
    активна INTEGER DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  console.log('investments tables ready (multi-metal + t212_snapshots + wealth_snapshots + wealth_goals)');

  // ── Bulgar Capital (дялов фонд с тримесечни дивиденти) ─────────
  // Позиция = един влог с фиксиран % годишна доходност, период на дивиденти.
  // Дивидентите се изплащат в кеш и влизат в personal_income (тип 'лихва_болгар').
  db.exec(`CREATE TABLE IF NOT EXISTS bulgar_positions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    име TEXT NOT NULL,
    дата_влог DATE NOT NULL,
    главница_orig REAL NOT NULL,
    валута_orig TEXT DEFAULT 'BGN',
    главница_eur REAL NOT NULL,
    лихва_pct REAL,
    период_месеци INTEGER DEFAULT 3,
    бележка TEXT,
    активна INTEGER DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS bulgar_transactions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    position_id INTEGER REFERENCES bulgar_positions(id) ON DELETE CASCADE,
    дата DATE NOT NULL,
    тип TEXT NOT NULL,
    сума REAL NOT NULL,
    валута TEXT DEFAULT 'EUR',
    bank_tx_id INTEGER,
    бележка TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  try { db.exec("CREATE INDEX IF NOT EXISTS idx_bulgar_tx_pos ON bulgar_transactions(position_id, дата DESC)"); } catch(_) {}
  try { db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_bulgar_tx_bank ON bulgar_transactions(bank_tx_id) WHERE bank_tx_id IS NOT NULL"); } catch(_) {}
  console.log('bulgar_capital tables ready');

  // ── Personal income (заплата / договор управление / дивидент / лихва / друго)
  // Източник: ProBanking импорт (link чрез bank_tx_id), друга банка (manual),
  // или директно ръчно въвеждане.
  db.exec(`CREATE TABLE IF NOT EXISTS personal_income (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    дата DATE NOT NULL,
    тип TEXT NOT NULL,
    сума REAL NOT NULL,
    валута TEXT DEFAULT 'EUR',
    източник TEXT DEFAULT '',
    бележка TEXT DEFAULT '',
    bank_tx_id INTEGER REFERENCES transactions(id),
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  try { db.exec("CREATE INDEX IF NOT EXISTS idx_personal_income_date ON personal_income(дата DESC)"); } catch(_) {}
  try { db.exec("CREATE INDEX IF NOT EXISTS idx_personal_income_tx ON personal_income(bank_tx_id) WHERE bank_tx_id IS NOT NULL"); } catch(_) {}
  console.log('personal_income table ready');

  // Събрани пари — сметки, които приложението не вижда (брокер на друго име,
  // друга банка, Revolut). Салдото се обновява ръчно. Виж lib/savingsSummary.
  db.exec(`CREATE TABLE IF NOT EXISTS savings_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    име TEXT NOT NULL,
    сума REAL NOT NULL DEFAULT 0,
    към_дата DATE,
    бележка TEXT DEFAULT '',
    включен INTEGER DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);

  // Contract templates & contracts
  db.exec(`CREATE TABLE IF NOT EXISTS contract_templates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    content TEXT NOT NULL,
    logo_path TEXT,
    is_default INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS contracts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    template_id INTEGER REFERENCES contract_templates(id),
    property_id INTEGER REFERENCES properties(id),
    contract_number TEXT,
    status TEXT DEFAULT 'draft',
    landlord_name TEXT, landlord_address TEXT, landlord_egn TEXT, landlord_phone TEXT,
    tenant_name TEXT, tenant_address TEXT, tenant_egn TEXT,
    tenant_phone TEXT, tenant_email TEXT,
    property_address TEXT, property_description TEXT, property_area REAL,
    monthly_rent REAL, currency TEXT DEFAULT 'EUR',
    deposit REAL DEFAULT 0, payment_day INTEGER DEFAULT 5,
    start_date DATE, end_date DATE,
    conditions TEXT, notes TEXT,
    pdf_path TEXT, sent_at DATETIME, activated_at DATETIME, terminated_at DATETIME,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  // Migrate new contract fields
  ['landlord_type TEXT DEFAULT \'физическо\'','landlord_lk TEXT','landlord_lk_date TEXT',
   'tenant_doc TEXT','tenant_doc_date TEXT','tenant_doc_country TEXT','tenant_dob TEXT','delivery_date DATE',
   // Номерът на документа имаше само етикет във формата, но не и собствена
   // колона — вписваше се в tenant_doc_date (дата!), а разчетеният номер се
   // изхвърляше. Отделно поле + пренасяне на заварените стойности по-долу.
   'tenant_doc_number TEXT','tenant_doc_valid_until TEXT',
   'tenant_mol TEXT',
   'абонат_ток TEXT','абонат_вода TEXT','абонат_тец TEXT','абонат_вход TEXT',
   'tenant_user_id INTEGER REFERENCES users(id)',
   'renewal_notice_sent_at DATETIME',
   "payment_method TEXT DEFAULT 'банков превод'",
   'pro_rata_amount REAL',
   'pro_rata_end_date DATE',
   'keys_door INTEGER DEFAULT 1',
   'keys_chip INTEGER DEFAULT 1',
   'property_state TEXT',
   'inventory TEXT',
   'protocol_pdf_path TEXT',
   'id_front_path TEXT',
   'id_back_path TEXT',
   'signed_pdf_path TEXT',
   'signed_at DATE',
   "kind TEXT DEFAULT 'наем'",
   // Разсрочен депозит по Чл.13 — при подписване / с 1-вия наем / с 2-рия.
   // NULL и в трите = заварен договор, целият депозит при подписване
   // (виж lib/depositSchedule.js). Затова НЕ се попълват с подразбиране.
   'deposit_at_signing REAL',
   'deposit_part_1 REAL',
   'deposit_part_2 REAL',
   // Разсрочване на повече от два месеца: JSON масив със сумите по наемни
   // месеци. deposit_part_1/2 остават само за заварените договори — четат се,
   // когато тази колона е празна (виж lib/depositSchedule.js).
   'deposit_months TEXT',
   // Втори наемател — страна по договора, солидарно отговорен. Огледало на
   // tenant_*; при трети и следващ ще трябва отделна таблица, но за двойка
   // или съквартиранти това стига и не пипа нищо съществуващо.
   'tenant2_name TEXT', 'tenant2_egn TEXT', 'tenant2_address TEXT',
   'tenant2_phone TEXT', 'tenant2_email TEXT', 'tenant2_mol TEXT',
   'tenant2_doc TEXT', 'tenant2_doc_number TEXT', 'tenant2_doc_valid_until TEXT',
   'tenant2_doc_date TEXT', 'tenant2_doc_country TEXT', 'tenant2_dob TEXT',
   // Уредите се споделят с наемателя в приложението Smart Life (lib/smartlifeSharing.js):
   // с кой акаунт, кога е споделено и кога е махнато след изнасяне.
   'smartlife_account TEXT', 'smartlife_shared_at TEXT', 'smartlife_unshared_at TEXT'
  ].forEach(col => { try { db.exec(`ALTER TABLE contracts ADD COLUMN ${col}`); } catch(_) {} });
  // Архивираните договори са качени вече подписани — сканът им Е подписаният
  // екземпляр. Еднократно ги отбелязваме като такива (флаг в settings, иначе
  // всеки рестарт би върнал ръчно премахнат екземпляр).
  try {
    const done = db.prepare("SELECT value FROM settings WHERE key='signed_copy_backfill'").get();
    if (!done) {
      db.exec(`UPDATE contracts SET signed_pdf_path = pdf_path,
                 signed_at = COALESCE(signed_at, start_date, date(created_at))
               WHERE signed_pdf_path IS NULL AND pdf_path IS NOT NULL
                 AND notes LIKE '📎 Архивиран съществуващ договор%'`);
      db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('signed_copy_backfill', '1')").run();
    }
  } catch(_) {}
  // Вид договор: 'наем' (по подразбиране) | 'интернет' (Sky като доставчик на
  // интернет — не пипа наема на имота, не пуска наемна фактура, отделен списък).
  try { db.exec("ALTER TABLE contract_templates ADD COLUMN kind TEXT DEFAULT 'наем'"); } catch(_) {}
  try {
    const done = db.prepare("SELECT value FROM settings WHERE key='contract_kind_backfill'").get();
    if (!done) {
      db.exec("UPDATE contract_templates SET kind='интернет' WHERE LOWER(name) LIKE '%интернет%'");
      db.exec(`UPDATE contracts SET kind='интернет'
               WHERE COALESCE(kind,'наем')='наем' AND (
                 template_id IN (SELECT id FROM contract_templates WHERE kind='интернет')
                 OR property_id IN (SELECT id FROM properties WHERE адрес LIKE '%само интернет%'))`);
      db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('contract_kind_backfill', '1')").run();
    }
  } catch(_) {}
  console.log('contracts tables ready');
  seedContractTemplate(db);
  seedBgContractTemplate(db);
  seedInternetContractTemplates(db);
  seedProtocolTemplate(db);

  // Rent invoices
  db.exec(`CREATE TABLE IF NOT EXISTS rent_invoices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    invoice_number TEXT UNIQUE,
    type TEXT DEFAULT 'invoice',
    related_invoice_id INTEGER REFERENCES rent_invoices(id),
    credit_note_reason TEXT,
    property_id INTEGER REFERENCES properties(id),
    month TEXT,
    tenant_name TEXT,
    recipient_name TEXT,
    recipient_address TEXT,
    recipient_eik TEXT,
    recipient_mol TEXT,
    amount REAL,
    vat_rate REAL DEFAULT 0,
    vat_amount REAL DEFAULT 0,
    total REAL,
    payment_type TEXT,
    tax_event_date DATE,
    due_date DATE,
    issued_at DATE DEFAULT (date('now')),
    sent_at DATETIME,
    pdf_path TEXT,
    notes TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  // Migrate existing invoices table columns
  try { db.exec("ALTER TABLE rent_invoices ADD COLUMN type TEXT DEFAULT 'invoice'"); } catch(_) {}
  // Продукт/група на фактурата: 'наем' (по подразбиране) | 'интернет' | ...
  try { db.exec("ALTER TABLE rent_invoices ADD COLUMN product TEXT DEFAULT 'наем'"); } catch(_) {}
  try { db.exec("ALTER TABLE rent_invoices ADD COLUMN related_invoice_id INTEGER"); } catch(_) {}
  try { db.exec("ALTER TABLE rent_invoices ADD COLUMN credit_note_reason TEXT"); } catch(_) {}
  try { db.exec("ALTER TABLE rent_invoices ADD COLUMN recipient_mol TEXT"); } catch(_) {}
  try { db.exec("ALTER TABLE rent_invoices ADD COLUMN tax_event_date DATE"); } catch(_) {}
  try { db.exec("ALTER TABLE rent_invoices ADD COLUMN due_date DATE"); } catch(_) {}
  try { db.exec("ALTER TABLE rent_invoices ADD COLUMN paid_at DATETIME"); console.log('Migration: added rent_invoices.paid_at'); } catch(_) {}
  try { db.exec("ALTER TABLE rent_invoices ADD COLUMN payment_method TEXT"); console.log('Migration: added rent_invoices.payment_method'); } catch(_) {}
  try { db.exec("ALTER TABLE rent_invoices ADD COLUMN addons_total REAL DEFAULT 0"); console.log('Migration: added rent_invoices.addons_total'); } catch(_) {}
  try { db.exec("ALTER TABLE rent_invoices ADD COLUMN addons_json TEXT"); console.log('Migration: added rent_invoices.addons_json'); } catch(_) {}
  // Кой е издал документа: NULL = организацията, иначе owners.id (lib/invoiceIssuer.js)
  try { db.exec("ALTER TABLE rent_invoices ADD COLUMN issuer_owner_id INTEGER"); console.log('Migration: added rent_invoices.issuer_owner_id'); } catch(_) {}
  // Депозитната фактура се връзва към ДОГОВОРА, не към имота: при смяна на
  // наемател депозитът на новия договор трябва пак да излиза за фактуриране.
  // Заварените депозитни фактури се съотнасят еднократно към договора на имота,
  // започнал последен преди датата на издаване (contracts е създадена по-горе).
  try { db.exec("ALTER TABLE rent_invoices ADD COLUMN contract_id INTEGER"); console.log('Migration: added rent_invoices.contract_id'); } catch(_) {}
  // Платена въз основа на вече отчетено плащане (банков превод / ръчно плащане в
  // Наематели) — lib/invoiceReconcile.js. Такива фактури НЕ се броят втори път
  // в Наематели/матрицата; ако източникът изчезне, статусът пада.
  try { db.exec("ALTER TABLE rent_invoices ADD COLUMN bank_tx_id INTEGER"); console.log('Migration: added rent_invoices.bank_tx_id'); } catch(_) {}
  try { db.exec("ALTER TABLE rent_invoices ADD COLUMN manual_payment_id INTEGER"); console.log('Migration: added rent_invoices.manual_payment_id'); } catch(_) {}
  try {
    const done = db.prepare("SELECT value FROM settings WHERE key='deposit_contract_backfill'").get();
    if (!done) {
      db.exec(`UPDATE rent_invoices SET contract_id = (
                 SELECT c.id FROM contracts c
                 WHERE c.property_id = rent_invoices.property_id
                   AND (c.start_date IS NULL OR c.start_date <= COALESCE(rent_invoices.issued_at, date('now')))
                 ORDER BY (c.status='active') DESC, c.start_date DESC, c.id DESC LIMIT 1)
               WHERE product='депозит' AND contract_id IS NULL`);
      db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('deposit_contract_backfill', '1')").run();
    }
  } catch(_) {}
  // Коя вноска от депозита е тази фактура (1 при подписване, 2 с 1-вия наем,
  // 3 с 2-рия). NULL = заварена фактура за целия депозит. Пазачът за дубликат
  // е по (договор, вноска) — иначе втората вноска нямаше да може да се издаде.
  try { db.exec("ALTER TABLE rent_invoices ADD COLUMN deposit_part INTEGER"); console.log('Migration: added rent_invoices.deposit_part'); } catch(_) {}
  console.log('rent_invoices table ready');

  // Addon services catalog + tenant subscriptions
  db.exec(`CREATE TABLE IF NOT EXISTS addon_services (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    description TEXT,
    icon TEXT,
    monthly_price REAL NOT NULL DEFAULT 0,
    deposit_amount REAL NOT NULL DEFAULT 0,
    currency TEXT DEFAULT 'EUR',
    active INTEGER DEFAULT 1,
    sort_order INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  try { db.exec("ALTER TABLE addon_services ADD COLUMN property_scope TEXT DEFAULT 'all'"); console.log('Migration: added addon_services.property_scope'); } catch(_) {}
  // Backfill за съществуващите услуги: Стелаж → storage, Интернет/ТВ/уреди → residential
  db.exec("UPDATE addon_services SET property_scope = 'storage' WHERE property_scope IS NULL AND name = 'Стелаж'");
  db.exec("UPDATE addon_services SET property_scope = 'residential' WHERE property_scope IS NULL OR property_scope = ''");
  db.exec("UPDATE addon_services SET property_scope = 'residential' WHERE property_scope = 'all' AND name IN ('Интернет','Телевизор','Кафемашина','Прахосмукачка','Робот-прахосмукачка','Микровълнова','PlayStation 5')");
  db.exec("UPDATE addon_services SET property_scope = 'storage' WHERE name = 'Стелаж'");
  // Реална снимка на конкретния уред (модел/марка се пише в description) —
  // вместо само generic emoji икона.
  try { db.exec("ALTER TABLE addon_services ADD COLUMN photo_path TEXT"); console.log('Migration: added addon_services.photo_path'); } catch(_) {}

  db.exec(`CREATE TABLE IF NOT EXISTS tenant_addons (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    service_id INTEGER NOT NULL REFERENCES addon_services(id),
    property_id INTEGER REFERENCES properties(id),
    status TEXT NOT NULL DEFAULT 'pending',
    requested_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    activated_at DATETIME,
    stopped_at DATETIME,
    deposit_charged INTEGER DEFAULT 0,
    deposit_charged_invoice_id INTEGER,
    deposit_refunded INTEGER DEFAULT 0,
    admin_notes TEXT
  )`);
  // Seed initial catalog only if empty
  const addonCount = db.prepare('SELECT COUNT(*) as cnt FROM addon_services').get();
  if (addonCount.cnt === 0) {
    const ins = db.prepare(`
      INSERT INTO addon_services (name, description, icon, monthly_price, deposit_amount, sort_order, property_scope)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    const seed = [
      ['Интернет', 'Wi-Fi 300 Mbps, фиксиран месечен абонамент', '🌐', 15, 0, 10, 'residential'],
      ['Телевизор', 'Телевизор с дистанционно', '📺', 12, 0, 15, 'residential'],
      ['Кафемашина', 'Кафемашина за еспресо', '☕', 10, 0, 20, 'residential'],
      ['Прахосмукачка', 'Безжична прахосмукачка', '🧹', 8, 0, 30, 'residential'],
      ['Робот-прахосмукачка', 'Роботизирана прахосмукачка', '🤖', 15, 50, 40, 'residential'],
      ['Микровълнова', 'Микровълнова фурна', '🍱', 5, 0, 50, 'residential'],
      ['PlayStation 5', 'Конзола с контролер и 2 игри', '🎮', 30, 200, 60, 'residential'],
      ['Стелаж', 'Метален стелаж за гараж/мазе (за съхранение на вещи)', '📦', 5, 0, 70, 'storage'],
    ];
    for (const s of seed) ins.run(...s);
    console.log('Seeded addon_services catalog with', seed.length, 'items');
  }
  // Idempotent: ако базата вече е seed-ната, гарантирай че следните са добавени
  const ensureAddon = (name, description, icon, monthly_price, deposit_amount, sort_order, property_scope) => {
    const exists = db.prepare('SELECT 1 FROM addon_services WHERE name = ?').get(name);
    if (!exists) {
      db.prepare(`
        INSERT INTO addon_services (name, description, icon, monthly_price, deposit_amount, sort_order, active, property_scope)
        VALUES (?, ?, ?, ?, ?, ?, 1, ?)
      `).run(name, description, icon, monthly_price, deposit_amount, sort_order, property_scope || 'all');
      console.log(`Added ${name} to addon catalog`);
    }
  };
  ensureAddon('Телевизор', 'Телевизор с дистанционно',                              '📺', 12, 0,  15, 'residential');
  ensureAddon('Стелаж',    'Метален стелаж за гараж/мазе (за съхранение на вещи)',  '📦',  5, 0,  70, 'storage');
  console.log('addon_services + tenant_addons ready');

  // Support tickets + messages + attachments + notifications
  db.exec(`CREATE TABLE IF NOT EXISTS support_tickets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    property_id INTEGER REFERENCES properties(id),
    category TEXT,
    priority TEXT DEFAULT 'normal',
    title TEXT NOT NULL,
    description TEXT,
    status TEXT NOT NULL DEFAULT 'open',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    resolved_at DATETIME,
    last_admin_read_at DATETIME,
    last_tenant_read_at DATETIME
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS support_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ticket_id INTEGER NOT NULL REFERENCES support_tickets(id),
    author_role TEXT NOT NULL,
    author_user_id INTEGER,
    message TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS support_attachments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ticket_id INTEGER REFERENCES support_tickets(id),
    message_id INTEGER REFERENCES support_messages(id),
    filename TEXT NOT NULL,
    original_name TEXT,
    mime_type TEXT,
    size INTEGER,
    uploaded_by_role TEXT,
    uploaded_by_user_id INTEGER,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS notifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    recipient_type TEXT NOT NULL,
    recipient_user_id INTEGER,
    kind TEXT NOT NULL,
    title TEXT NOT NULL,
    body TEXT,
    link TEXT,
    ref_type TEXT,
    ref_id INTEGER,
    read_at DATETIME,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  try { db.exec("CREATE INDEX IF NOT EXISTS idx_notif_recipient ON notifications(recipient_type, recipient_user_id, read_at, created_at DESC)"); } catch(_) {}
  try { db.exec("CREATE INDEX IF NOT EXISTS idx_tickets_status ON support_tickets(status, updated_at DESC)"); } catch(_) {}
  console.log('support_tickets + notifications ready');

  // Internet reselling: per-property routers + plans + accounts + purchases
  db.exec(`CREATE TABLE IF NOT EXISTS routers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    property_id INTEGER REFERENCES properties(id),
    name TEXT,
    model TEXT,
    host TEXT NOT NULL,
    api_port INTEGER DEFAULT 8728,
    api_user TEXT,
    api_pass TEXT,
    use_tls INTEGER DEFAULT 0,
    status TEXT DEFAULT 'unknown',
    last_seen_at DATETIME,
    last_error TEXT,
    notes TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(property_id)
  )`);
  // Router mode: 'hotspot' (per-tenant captive portal, default) | 'flat' (1 наемател, фикс. такса —
  // без логин; Skyrent пуска/спира целия интернет през firewall cutoff правило)
  try { db.exec("ALTER TABLE routers ADD COLUMN mode TEXT DEFAULT 'hotspot'"); console.log('Migration: added routers.mode'); } catch(_) {}
  try { db.exec("ALTER TABLE routers ADD COLUMN lan_interface TEXT DEFAULT 'bridge'"); console.log('Migration: added routers.lan_interface'); } catch(_) {}
  // Poll-based контрол: рутерът сам дърпа желаното състояние ИЗХОДЯЩО (някои ISP-та
  // режат входящия достъп при спрян нет → Skyrent не може да достигне рутера да го
  // пусне; затова рутерът пита). desired_access=1 пуснат / 0 спрян. poll_token =
  // споделена тайна в poll URL-а. poll_seen_at = последен contact от рутера.
  try { db.exec("ALTER TABLE routers ADD COLUMN desired_access INTEGER DEFAULT 1"); console.log('Migration: added routers.desired_access'); } catch(_) {}
  try { db.exec("ALTER TABLE routers ADD COLUMN poll_token TEXT"); console.log('Migration: added routers.poll_token'); } catch(_) {}
  try { db.exec("ALTER TABLE routers ADD COLUMN poll_seen_at DATETIME"); console.log('Migration: added routers.poll_seen_at'); } catch(_) {}
  // enforce_cutoff=1 (default): при изтичане/неплащане cron-ът реже нета на рутера.
  // enforce_cutoff=0: акаунтът пак се маркира 'expired' (за фактуриране/отчет),
  // но router.disableUser НЕ се вика — интернетът остава пуснат независимо от плащане.
  try { db.exec("ALTER TABLE routers ADD COLUMN enforce_cutoff INTEGER DEFAULT 1"); console.log('Migration: added routers.enforce_cutoff'); } catch(_) {}

  // Библиотека с прочетени/клонирани RFID/NFC чипове за вход (Proxmark3 workflow).
  // property_id е опционален — много врати (входна врата на блок, общи части)
  // не са отделен "имот" в Skyrent, затова label носи свободен текст за локацията.
  db.exec(`CREATE TABLE IF NOT EXISTS access_chips (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    property_id INTEGER REFERENCES properties(id),
    label TEXT NOT NULL,
    chip_type TEXT DEFAULT 'MIFARE Classic 1K',
    uid TEXT NOT NULL,
    keys_json TEXT,
    dump_b64 TEXT,
    notes TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  try { db.exec("CREATE INDEX IF NOT EXISTS idx_access_chips_property ON access_chips(property_id)"); } catch(_) {}

  db.exec(`CREATE TABLE IF NOT EXISTS internet_plans (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    description TEXT,
    duration_days INTEGER NOT NULL,
    price REAL NOT NULL,
    speed_down_mbps INTEGER,
    speed_up_mbps INTEGER,
    currency TEXT DEFAULT 'EUR',
    active INTEGER DEFAULT 1,
    sort_order INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS internet_accounts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    property_id INTEGER REFERENCES properties(id),
    username TEXT NOT NULL,
    password TEXT NOT NULL,
    mac_address TEXT,
    status TEXT NOT NULL DEFAULT 'inactive',
    valid_from DATETIME,
    valid_until DATETIME,
    total_paid REAL DEFAULT 0,
    router_synced_at DATETIME,
    router_state TEXT,
    notes TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(user_id)
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS internet_purchases (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id INTEGER NOT NULL REFERENCES internet_accounts(id),
    plan_id INTEGER NOT NULL REFERENCES internet_plans(id),
    plan_name TEXT,
    amount REAL NOT NULL,
    duration_days INTEGER NOT NULL,
    currency TEXT DEFAULT 'EUR',
    status TEXT NOT NULL DEFAULT 'pending',
    stripe_session_id TEXT UNIQUE,
    stripe_payment_intent_id TEXT,
    paid_at DATETIME,
    applied_at DATETIME,
    valid_from DATETIME,
    valid_until DATETIME,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  // Връзка към авто-генерираната фактура при плащане
  try { db.exec("ALTER TABLE internet_purchases ADD COLUMN invoice_id INTEGER REFERENCES rent_invoices(id)"); } catch(_) {}
  // План само за определени имоти (CSV от property id; NULL/празно = всички с рутер).
  // Иначе всеки наемател вижда всички планове и избира най-евтиния — Конджа (ап.46)
  // купи „Net 500" за 15 € вместо плана за Фонтани за 25,98 €.
  try { db.exec("ALTER TABLE internet_plans ADD COLUMN property_ids TEXT"); } catch(_) {}
  try { db.exec("CREATE INDEX IF NOT EXISTS idx_inet_accounts_status ON internet_accounts(status, valid_until)"); } catch(_) {}
  // Seed plans only if empty
  const planCount = db.prepare('SELECT COUNT(*) as cnt FROM internet_plans').get();
  if (planCount.cnt === 0) {
    const ins = db.prepare(`
      INSERT INTO internet_plans (name, description, duration_days, price, speed_down_mbps, speed_up_mbps, sort_order)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    const seed = [
      ['24 часа',  'Кратък достъп до 24 часа',    1,   3.00, 100, 50, 10],
      ['7 дни',    'Седмичен пакет',               7,  10.00, 100, 50, 20],
      ['1 месец',  'Месечен пакет — най-изгоден',  30, 25.00, 100, 50, 30],
      ['3 месеца', 'Тримесечен пакет',             90, 65.00, 100, 50, 40],
    ];
    for (const s of seed) ins.run(...s);
    console.log('Seeded internet_plans with', seed.length, 'plans');
  }
  console.log('internet_* tables ready');
  // Интернет фактурите се издават от webhook-а СЛЕД успешно Stripe плащане, но
  // досега не се маркираха като платени. Еднократно: платена покупка (по имот,
  // сума и ден) → фактурата е платена със Stripe.
  try {
    const done = db.prepare("SELECT value FROM settings WHERE key='internet_invoice_paid_backfill'").get();
    if (!done) {
      db.exec(`UPDATE rent_invoices SET
                 paid_at = (SELECT p.paid_at FROM internet_purchases p JOIN internet_accounts a ON a.id = p.account_id
                            WHERE p.status='paid' AND a.property_id = rent_invoices.property_id
                              AND ABS(p.amount - rent_invoices.total) < 0.01
                              AND date(p.paid_at) = date(rent_invoices.issued_at) LIMIT 1),
                 payment_method = 'stripe'
               WHERE product='интернет' AND type='invoice' AND paid_at IS NULL
                 AND EXISTS (SELECT 1 FROM internet_purchases p JOIN internet_accounts a ON a.id = p.account_id
                             WHERE p.status='paid' AND a.property_id = rent_invoices.property_id
                               AND ABS(p.amount - rent_invoices.total) < 0.01
                               AND date(p.paid_at) = date(rent_invoices.issued_at))`);
      db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('internet_invoice_paid_backfill', '1')").run();
    }
  } catch(_) {}


  // Stripe payment records
  db.exec(`CREATE TABLE IF NOT EXISTS stripe_payments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    invoice_id INTEGER REFERENCES rent_invoices(id),
    session_id TEXT UNIQUE,
    payment_intent_id TEXT,
    status TEXT DEFAULT 'pending',
    amount REAL,
    currency TEXT DEFAULT 'eur',
    customer_email TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    paid_at DATETIME
  )`);
  try { db.exec("CREATE INDEX IF NOT EXISTS idx_stripe_payments_invoice ON stripe_payments(invoice_id)"); } catch(_) {}
  console.log('stripe_payments table ready');

  // Пазарни сигнали (lib/marketSignals): таблицата + началните данни от
  // config/market_signals/*.csv (само липсващите редове).
  require('../lib/marketSignals/store').ensureMarketTables(db);

  // Огледало на Stripe баланса (lib/stripeSync.js): всяко движение с таксата и
  // нетото, и с кой превод (payout) е стигнало до банката. Само кеш за четене —
  // истината е в Stripe; синхронизацията го презаписва. Датите са софийско време.
  require('../lib/stripeSync').ensureStripeTables(db);

  // Качените от портала на НАП файлове по ДДС (DEKLAR/PRODAGBI/POKUPKI/VIES) —
  // по един ред на месец; сверката със Skyrent е в routes/vat.js.
  require('../lib/vatStore').ensureVatTables(db);
  require('../lib/spending').ensureSpendTables(db);

  // Manual rent payments (cash / other bank account)
  db.exec(`CREATE TABLE IF NOT EXISTS manual_rent_payments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    property_id INTEGER NOT NULL REFERENCES properties(id),
    month TEXT NOT NULL,
    amount REAL DEFAULT 0,
    payment_type TEXT DEFAULT 'брой',
    notes TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(property_id, month)
  )`);
  console.log('manual_rent_payments table ready');

  // Tenant history table
  db.exec(`CREATE TABLE IF NOT EXISTS tenant_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    property_id INTEGER NOT NULL REFERENCES properties(id),
    tenant_name TEXT NOT NULL,
    start_date DATE,
    end_date DATE,
    monthly_rent REAL DEFAULT 0,
    deposit REAL DEFAULT 0,
    conditions TEXT,
    notes TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  console.log('tenant_history table ready');

  // Указател на наематели — преизползваеми контактни данни за договори (без финанси).
  // Брокерът създава наемател веднъж и го избира при нов договор.
  db.exec(`CREATE TABLE IF NOT EXISTS tenant_directory (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    egn TEXT,
    address TEXT,
    phone TEXT,
    email TEXT,
    doc_type TEXT,
    doc_date TEXT,
    doc_country TEXT,
    dob TEXT,
    notes TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  try { db.exec("ALTER TABLE tenant_directory ADD COLUMN doc_number TEXT"); console.log('Migration: added tenant_directory.doc_number'); } catch(_) {}
  console.log('tenant_directory table ready');

  // Пренасяне на заварените номера на документи: досега номерът попадаше в
  // tenant_doc_date (полето беше етикетирано „Номер на документа") или се
  // навиваше в текста на tenant_doc / doc_type („документ № 641228123, изд. от…").
  try {
    const done = db.prepare("SELECT value FROM settings WHERE key='doc_number_backfill'").get();
    if (!done) {
      const numOf = (v) => {
        const s = String(v || "").replace(/[^0-9A-Za-z]/g, "");
        const m = String(v || "").match(/(?:^|\D)(\d{9})(?:\D|$)/);
        return m ? m[1] : (/^\d{9}$/.test(s) ? s : "");
      };
      let moved = 0;
      for (const c of db.prepare("SELECT id, tenant_doc, tenant_doc_date, tenant_doc_number FROM contracts").all()) {
        if (c.tenant_doc_number) continue;
        const fromDate = /^\d{9}$/.test(String(c.tenant_doc_date || "").trim()) ? String(c.tenant_doc_date).trim() : "";
        const fromDoc  = numOf(c.tenant_doc);
        const num = fromDate || fromDoc;
        if (!num) continue;
        db.prepare("UPDATE contracts SET tenant_doc_number=?, tenant_doc_date=?, tenant_doc=? WHERE id=?")
          .run(num, fromDate ? "" : (c.tenant_doc_date || ""), /лична|паспорт/i.test(c.tenant_doc || "") || !c.tenant_doc ? (c.tenant_doc || "лична карта") : "лична карта", c.id);
        moved++;
      }
      for (const p of db.prepare("SELECT id, doc_type, doc_date, doc_number FROM tenant_directory").all()) {
        if (p.doc_number) continue;
        const fromDate = /^\d{9}$/.test(String(p.doc_date || "").trim()) ? String(p.doc_date).trim() : "";
        const num = fromDate || numOf(p.doc_type);
        if (!num) continue;
        db.prepare("UPDATE tenant_directory SET doc_number=?, doc_date=? WHERE id=?").run(num, fromDate ? "" : (p.doc_date || ""), p.id);
        moved++;
      }
      db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('doc_number_backfill', ?)").run(String(moved));
      if (moved) console.log('Migration: пренесени номера на документи →', moved);
    }
  } catch (e) { console.warn('doc_number backfill skipped:', e.message); }

  // Бланките ползваха два взаимно изключващи се начина за номера на документа:
  // „л.к. № {{НАЕМАТЕЛ_ДОКУМЕНТ}}" (= вид документ!) и „{{НАЕМАТЕЛ_ДОКУМЕНТ}} №
  // {{НАЕМАТЕЛ_ДОКУМЕНТ_ДАТА}}" (= дата на мястото на номера). Оттук нататък:
  // _ВИД = вид, _НОМЕР = номер, _ДАТА = дата на издаване, _ВАЛИДЕН = валиден до.
  try {
    const done = db.prepare("SELECT value FROM settings WHERE key='doc_placeholder_rewrite'").get();
    if (!done) {
      const REPL = [
        ["{{НАЕМАТЕЛ_ДОКУМЕНТ}} № {{НАЕМАТЕЛ_ДОКУМЕНТ_ДАТА}}", "{{НАЕМАТЕЛ_ДОКУМЕНТ_ВИД}} № {{НАЕМАТЕЛ_ДОКУМЕНТ_НОМЕР}}"],
        ["№ {{НАЕМАТЕЛ_ДОКУМЕНТ_ДАТА}}", "№ {{НАЕМАТЕЛ_ДОКУМЕНТ_НОМЕР}}"],
        ["л.к. № {{НАЕМАТЕЛ_ДОКУМЕНТ}}", "л.к. № {{НАЕМАТЕЛ_ДОКУМЕНТ_НОМЕР}}"],
        ["документ за самоличност {{НАЕМАТЕЛ_ДОКУМЕНТ}}", "документ за самоличност {{НАЕМАТЕЛ_ДОКУМЕНТ_ВИД}} № {{НАЕМАТЕЛ_ДОКУМЕНТ_НОМЕР}}"],
        ["документ / ID document {{НАЕМАТЕЛ_ДОКУМЕНТ}}", "документ / ID document {{НАЕМАТЕЛ_ДОКУМЕНТ_ВИД}} № {{НАЕМАТЕЛ_ДОКУМЕНТ_НОМЕР}}"],
      ];
      let fixed = 0;
      for (const t of db.prepare("SELECT id, content FROM contract_templates").all()) {
        let c = t.content || "";
        const before = c;
        for (const [a, b] of REPL) c = c.split(a).join(b);
        if (c !== before) { db.prepare("UPDATE contract_templates SET content=? WHERE id=?").run(c, t.id); fixed++; }
      }
      db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('doc_placeholder_rewrite', ?)").run(String(fixed));
      if (fixed) console.log('Migration: поправени бланки (номер на документ) →', fixed);
    }
  } catch (e) { console.warn('doc placeholder rewrite skipped:', e.message); }

  // Чл.13 — разсрочването на депозита става попълваемо.
  //
  // Бланката ОТДАВНА предвижда депозитът да се плаща на три части, но с
  // многоточия за ръчно писане и със заковани „януари" и „февруари" — верни
  // само за договор, започнал през декември. Тук изречението се заменя с
  // плейсхолдъри, които се пълнят от lib/depositSchedule.js.
  //
  // Пазачи, за да не изяде ръчна редакция ([[feedback_migrations_rerun_undo_manual_fixes]]):
  //   • флаг в settings → минава веднъж;
  //   • пипа само бланка, в която още стои старото изречение С многоточия;
  //   • бланка, която вече носи плейсхолдъра, се прескача.
  try {
    const done = db.prepare("SELECT value FROM settings WHERE key='deposit_split_placeholders'").get();
    if (!done) {
      // Броят точки се различава между бланките — затова шаблон, не точен низ.
      const OLD = /Депозита ще бъде платен по следния начин:[\s\S]*?наема за месец февруари\./;
      const NEW = 'Депозита ще бъде платен по следния начин: {{ДЕПОЗИТ_ПРИ_ПОДПИС}} от депозита '
                + 'се заплащат със сключването на договора, {{ДЕПОЗИТ_ВНОСКА_1}} от депозита се '
                + 'заплащат с плащането на наема за месец {{ДЕПОЗИТ_МЕСЕЦ_1}} и останалите '
                + '{{ДЕПОЗИТ_ВНОСКА_2}} от депозита се заплащат с плащането на наема за месец '
                + '{{ДЕПОЗИТ_МЕСЕЦ_2}}.';
      let fixed = 0;
      for (const t of db.prepare("SELECT id, content FROM contract_templates").all()) {
        const c = t.content || '';
        if (c.includes('{{ДЕПОЗИТ_ПРИ_ПОДПИС}}')) continue;   // вече е мигрирана
        if (!OLD.test(c)) continue;                            // пипана на ръка или друга бланка
        db.prepare("UPDATE contract_templates SET content=? WHERE id=?").run(c.replace(OLD, NEW), t.id);
        fixed++;
      }
      db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('deposit_split_placeholders', ?)").run(String(fixed));
      if (fixed) console.log('Migration: Чл.13 с плейсхолдъри за разсрочен депозит →', fixed);
    }
  } catch (e) { console.warn('deposit split placeholders skipped:', e.message); }

  // Нотариални актове — качени документи (PDF/JPEG→PDF) + извлечен текст/данни.
  // Свързват се с имот; могат да обновят данните му и да открият допълнителни
  // единици (мазета/паркоместа) за добавяне в портфолиото.
  db.exec(`CREATE TABLE IF NOT EXISTS property_deeds (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    property_id INTEGER REFERENCES properties(id),
    pdf_path TEXT NOT NULL,
    original_format TEXT,
    cadastral_id TEXT,
    deed_number TEXT,
    deed_date TEXT,
    notary TEXT,
    area REAL,
    owner_name TEXT,
    extracted_text TEXT,
    extracted_json TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  try { db.exec("CREATE INDEX IF NOT EXISTS idx_property_deeds_property ON property_deeds(property_id)"); } catch(_) {}
  console.log('property_deeds table ready');
  // Кадастрален идентификатор на имота (от нотариалния акт)
  try { db.exec("ALTER TABLE properties ADD COLUMN cadastral_id TEXT"); console.log('Migration: added properties.cadastral_id'); } catch(_) {}

  // Property inventory (furniture, appliances) + files (photos, manuals)
  db.exec(`CREATE TABLE IF NOT EXISTS property_inventory (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    property_id INTEGER NOT NULL REFERENCES properties(id),
    category TEXT NOT NULL,
    name TEXT NOT NULL,
    brand TEXT DEFAULT '',
    model TEXT DEFAULT '',
    serial_number TEXT DEFAULT '',
    purchase_date DATE,
    purchase_price REAL,
    warranty_end DATE,
    notes TEXT DEFAULT '',
    common_problems TEXT DEFAULT '',
    sort_order INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS inventory_files (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    inventory_id INTEGER NOT NULL REFERENCES property_inventory(id),
    type TEXT NOT NULL,
    filename TEXT NOT NULL,
    original_name TEXT DEFAULT '',
    size INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  try { db.exec("CREATE INDEX IF NOT EXISTS idx_inventory_property ON property_inventory(property_id)"); } catch(_) {}
  try { db.exec("CREATE INDEX IF NOT EXISTS idx_inventory_files_inv ON inventory_files(inventory_id)"); } catch(_) {}
  console.log('property_inventory + inventory_files tables ready');

  // Property photos
  db.exec(`CREATE TABLE IF NOT EXISTS property_photos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    property_id INTEGER NOT NULL REFERENCES properties(id),
    filename TEXT NOT NULL,
    caption TEXT DEFAULT '',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  // Подредба на снимките. Дотук галерията вървеше само по дата на качване и
  // корицата в каталога беше „най-старата снимка" — за ап. 5 това се оказа
  // кадър от коридора с кофа в огледалото. Отрицателна стойност избутва напред;
  // 0 за всички = заварено поведение (по дата).
  try { db.exec("ALTER TABLE property_photos ADD COLUMN sort_order INTEGER DEFAULT 0"); console.log('Migration: added property_photos.sort_order'); } catch(_) {}
  console.log('property_photos table ready');

  // Смарт устройства. Схемата живееше в routes/smart.js, където се изпълнява
  // при СГЛОБЯВАНЕТО на рутера — а там `db` е per-request прокси без избрана
  // организация, затова ALTER-ите тихо пропадаха в catch. Резултат: колоната
  // `tenant_control` никога не се появи на ПРОД и управлението от приложението
  // на наемателя не работеше за НИТО едно устройство, в нито един имот
  // (открито 03.11.2026 при ап. 4А). Мястото на миграциите е тук, където се
  // пускат по веднъж за всяка org база.
  db.exec(`CREATE TABLE IF NOT EXISTS smart_devices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    property_id INTEGER,
    tuya_device_id TEXT UNIQUE,
    name TEXT,
    type TEXT DEFAULT 'breaker',
    enabled INTEGER DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  // Разрешено ли е наемателят да го управлява от портала.
  try { db.exec('ALTER TABLE smart_devices ADD COLUMN tenant_control INTEGER DEFAULT 0'); console.log('Migration: added smart_devices.tenant_control'); } catch(_) {}
  // Климатик без Wi-Fi през инфраред контролер: „дистанционната" в контролера.
  try { db.exec('ALTER TABLE smart_devices ADD COLUMN ir_remote_id TEXT'); console.log('Migration: added smart_devices.ir_remote_id'); } catch(_) {}
  // Изрично отключване на опасен вид (бушон, брава, портал) за наемателя.
  try { db.exec('ALTER TABLE smart_devices ADD COLUMN tenant_control_risky INTEGER DEFAULT 0'); console.log('Migration: added smart_devices.tenant_control_risky'); } catch(_) {}
  console.log('smart_devices table ready');

  // Изпратени напомняния за забавен наем. Водим ги, за да не тръгне второ
  // писмо за същия месец (нищо не ядосва изряден човек повече от три
  // напомняния за един наем) и за да се вижда кога е пратено последното.
  db.exec(`CREATE TABLE IF NOT EXISTS rent_reminders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    property_id INTEGER NOT NULL REFERENCES properties(id),
    month TEXT NOT NULL,
    sent_to TEXT NOT NULL,
    subject TEXT,
    body TEXT,
    sent_by TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  try { db.exec("CREATE INDEX IF NOT EXISTS idx_rent_reminders_prop_month ON rent_reminders(property_id, month)"); } catch(_) {}
  console.log('rent_reminders table ready');

  // Chat learning queue — weekly digest of tenant Q&A patterns that aren't
  // well-answered yet. Admin reviews each row and either approves (promoted
  // into chat_learned_faqs) or rejects. See [[skyrent-tenant-chat-agent]].
  db.exec(`CREATE TABLE IF NOT EXISTS chat_learning_queue (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    question TEXT NOT NULL,
    proposed_answer TEXT NOT NULL,
    scope TEXT NOT NULL DEFAULT 'per-apartment',
    property_ids TEXT,
    reasoning TEXT DEFAULT '',
    sample_count INTEGER DEFAULT 1,
    status TEXT DEFAULT 'pending',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    reviewed_at DATETIME,
    reviewed_by INTEGER REFERENCES users(id)
  )`);
  try { db.exec("CREATE INDEX IF NOT EXISTS idx_chat_learning_status ON chat_learning_queue(status, created_at DESC)"); } catch(_) {}
  console.log('chat_learning_queue table ready');

  // Approved learned FAQs — read by the tenant agent in addition to
  // apartment_knowledge. property_id NULL means global (all apartments).
  db.exec(`CREATE TABLE IF NOT EXISTS chat_learned_faqs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    property_id INTEGER REFERENCES properties(id),
    question TEXT NOT NULL,
    answer TEXT NOT NULL,
    source_queue_id INTEGER REFERENCES chat_learning_queue(id),
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  try { db.exec("CREATE INDEX IF NOT EXISTS idx_chat_learned_faqs_property ON chat_learned_faqs(property_id)"); } catch(_) {}
  console.log('chat_learned_faqs table ready');

  // Tenant chat history — AI assistant in Tenant Portal (Phase 2)
  db.exec(`CREATE TABLE IF NOT EXISTS tenant_chat_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_user_id INTEGER NOT NULL REFERENCES users(id),
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  try { db.exec("CREATE INDEX IF NOT EXISTS idx_tenant_chat_user_date ON tenant_chat_messages(tenant_user_id, created_at)"); } catch(_) {}
  console.log('tenant_chat_messages table ready');

  // Apartment knowledge base — for AI tenant chat agent (Phase 1)
  db.exec(`CREATE TABLE IF NOT EXISTS apartment_knowledge (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    property_id INTEGER NOT NULL UNIQUE REFERENCES properties(id),
    wifi_ssid TEXT DEFAULT '',
    wifi_password TEXT DEFAULT '',
    internet_provider TEXT DEFAULT '',
    internet_account TEXT DEFAULT '',
    building_info TEXT DEFAULT '',
    payment_instructions TEXT DEFAULT '',
    free_faq TEXT DEFAULT '',
    appliances_json TEXT DEFAULT '[]',
    contacts_json TEXT DEFAULT '[]',
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  try { db.exec("CREATE INDEX IF NOT EXISTS idx_apartment_knowledge_property ON apartment_knowledge(property_id)"); } catch(_) {}
  console.log('apartment_knowledge table ready');

  // Contract annexes
  db.exec(`CREATE TABLE IF NOT EXISTS contract_annexes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    contract_id INTEGER NOT NULL REFERENCES contracts(id),
    annex_number TEXT NOT NULL,
    annex_date DATE NOT NULL,
    new_end_date DATE NOT NULL,
    new_monthly_rent REAL NOT NULL,
    new_currency TEXT DEFAULT 'EUR',
    notes TEXT DEFAULT '',
    pdf_path TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  console.log('contract_annexes table ready');

  // Номерацията по издател: всеки собственик има своя серия, затова номерът е
  // уникален по (издател, номер), а не за цялата организация. Org 1 не се пипа
  // (няма собственици-издатели; таблицата ѝ е голяма) — само останалите.
  if (Number(db.orgId) > 1) {
    try { if (relaxInvoiceNumberUnique(db)) console.log(`Migration: org ${db.orgId} rent_invoices — номерът е уникален по издател`); }
    catch (e) { console.error(`Migration: org ${db.orgId} rent_invoices relax failed:`, e.message); }
  }
}

function runControlMigrations(db) {
  // Обработени Stripe събития — Stripe доставя „поне веднъж" и повтаря при
  // бавен отговор; без този запис едно плащане издаваше две фактури.
  db.exec(`CREATE TABLE IF NOT EXISTS stripe_events (
    id TEXT PRIMARY KEY,
    type TEXT,
    received_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS organizations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    status TEXT DEFAULT 'active',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  // Users table
  db.exec(`CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT DEFAULT 'broker',
    name TEXT DEFAULT '',
    email TEXT DEFAULT '',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  // Login audit log — security alerts + forensics
  db.exec(`CREATE TABLE IF NOT EXISTS login_audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER REFERENCES users(id),
    username TEXT,
    success INTEGER NOT NULL,
    ip TEXT,
    user_agent TEXT,
    totp_used INTEGER DEFAULT 0,
    failure_reason TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  try { db.exec("CREATE INDEX IF NOT EXISTS idx_login_audit_user_date ON login_audit(user_id, created_at DESC)"); } catch(_) {}
  console.log('login_audit table ready');

  try { db.exec("ALTER TABLE users ADD COLUMN phone TEXT DEFAULT ''");          console.log('Migration: added users.phone'); }          catch(_) {}
  try { db.exec("ALTER TABLE users ADD COLUMN must_change_password INTEGER DEFAULT 0"); console.log('Migration: added users.must_change_password'); } catch(_) {}
  try { db.exec("ALTER TABLE users ADD COLUMN last_login_at DATETIME");          console.log('Migration: added users.last_login_at'); }  catch(_) {}
  // Phase 2 SEPA DD autopay fields
  try { db.exec("ALTER TABLE users ADD COLUMN stripe_customer_id TEXT");         console.log('Migration: added users.stripe_customer_id'); }       catch(_) {}
  try { db.exec("ALTER TABLE users ADD COLUMN sepa_payment_method_id TEXT");     console.log('Migration: added users.sepa_payment_method_id'); }   catch(_) {}
  try { db.exec("ALTER TABLE users ADD COLUMN sepa_iban_last4 TEXT");            console.log('Migration: added users.sepa_iban_last4'); }          catch(_) {}
  try { db.exec("ALTER TABLE users ADD COLUMN autopay_enabled INTEGER DEFAULT 0"); console.log('Migration: added users.autopay_enabled'); }        catch(_) {}
  try { db.exec("ALTER TABLE users ADD COLUMN autopay_activated_at DATETIME");   console.log('Migration: added users.autopay_activated_at'); }    catch(_) {}
  try { db.exec("ALTER TABLE users ADD COLUMN autopay_day INTEGER DEFAULT 5");   console.log('Migration: added users.autopay_day'); }              catch(_) {}
  // TOTP 2FA — totp_secret stored once enabled, totp_backup_codes is a JSON
  // array of SHA-256 hashes (consumed on use).
  try { db.exec("ALTER TABLE users ADD COLUMN totp_secret TEXT");           console.log('Migration: added users.totp_secret'); }       catch(_) {}
  try { db.exec("ALTER TABLE users ADD COLUMN totp_enabled INTEGER DEFAULT 0"); console.log('Migration: added users.totp_enabled'); } catch(_) {}
  try { db.exec("ALTER TABLE users ADD COLUMN totp_backup_codes TEXT");     console.log('Migration: added users.totp_backup_codes'); } catch(_) {}
  // multi-tenancy колони (Phase 1) — ПРЕДИ seed-а (той ги реферира)
  try { db.exec("ALTER TABLE users ADD COLUMN organization_id INTEGER DEFAULT 1"); console.log('Migration: added users.organization_id'); } catch(_) {}
  try { db.exec("ALTER TABLE users ADD COLUMN is_superadmin INTEGER DEFAULT 0");   console.log('Migration: added users.is_superadmin'); }   catch(_) {}
  // Phase 2: trial основа за billing (Phase 3)
  try { db.exec("ALTER TABLE organizations ADD COLUMN plan TEXT DEFAULT 'trial'");  console.log('Migration: added organizations.plan'); }          catch(_) {}
  try { db.exec("ALTER TABLE organizations ADD COLUMN trial_ends_at DATETIME");     console.log('Migration: added organizations.trial_ends_at'); } catch(_) {}
  // Phase 3: Stripe SaaS billing
  try { db.exec("ALTER TABLE organizations ADD COLUMN stripe_customer_id TEXT");     console.log('Migration: added organizations.stripe_customer_id'); }     catch(_) {}
  try { db.exec("ALTER TABLE organizations ADD COLUMN stripe_subscription_id TEXT"); console.log('Migration: added organizations.stripe_subscription_id'); } catch(_) {}
  // Self-serve регистрация (Phase 2 open): email верификация на нови организации.
  // DEFAULT 1 → СЪЩЕСТВУВАЩИТЕ orgs остават верифицирани (не се заключват). Само
  // публичните self-serve signup-и се създават с 0 + verify_token (sha256).
  try { db.exec("ALTER TABLE organizations ADD COLUMN email_verified INTEGER DEFAULT 1"); console.log('Migration: added organizations.email_verified'); } catch(_) {}
  try { db.exec("ALTER TABLE organizations ADD COLUMN verify_token TEXT");                console.log('Migration: added organizations.verify_token'); }   catch(_) {}
  try { db.exec("ALTER TABLE organizations ADD COLUMN verify_expires DATETIME");          console.log('Migration: added organizations.verify_expires'); } catch(_) {}
  // Comp акаунт (безплатен за близки хора) — план без плащане; не се брои в MRR.
  try { db.exec("ALTER TABLE organizations ADD COLUMN comp INTEGER DEFAULT 0");            console.log('Migration: added organizations.comp'); } catch(_) {}
  // Phase 3+: Stripe Connect — наемодателят приема наеми ДИРЕКТНО в собствената
  // си банкова сметка (Express акаунт + direct charges). Различно от billing по-горе
  // (там платформата таксува org-а). connect_account_id = acct_...; charges_enabled
  // = готов да приема плащания; payouts_enabled = банковата сметка е потвърдена.
  try { db.exec("ALTER TABLE organizations ADD COLUMN connect_account_id TEXT");                     console.log('Migration: added organizations.connect_account_id'); }        catch(_) {}
  try { db.exec("ALTER TABLE organizations ADD COLUMN connect_charges_enabled INTEGER DEFAULT 0");    console.log('Migration: added organizations.connect_charges_enabled'); }   catch(_) {}
  try { db.exec("ALTER TABLE organizations ADD COLUMN connect_payouts_enabled INTEGER DEFAULT 0");    console.log('Migration: added organizations.connect_payouts_enabled'); }   catch(_) {}
  try { db.exec("ALTER TABLE organizations ADD COLUMN connect_details_submitted INTEGER DEFAULT 0");  console.log('Migration: added organizations.connect_details_submitted'); } catch(_) {}
  // Приемане на Общите условия при регистрация (правно доказателство за съгласие).
  try { db.exec("ALTER TABLE organizations ADD COLUMN terms_accepted_at DATETIME"); console.log('Migration: added organizations.terms_accepted_at'); } catch(_) {}

  // Phase 5: платформен команден център — broadcast оферти/новини + leads
  db.exec(`CREATE TABLE IF NOT EXISTS announcements (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    type TEXT NOT NULL DEFAULT 'news',          -- news | offer | service
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    cta_label TEXT,                             -- напр. "Интересувам се"
    active INTEGER DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS announcement_leads (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    announcement_id INTEGER NOT NULL REFERENCES announcements(id),
    organization_id INTEGER NOT NULL,
    user_id INTEGER,
    username TEXT, email TEXT, org_name TEXT,   -- денормализирано за лесен преглед
    note TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS announcement_dismissals (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    announcement_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    UNIQUE(announcement_id, user_id)
  )`);
  console.log('platform announcements tables ready');
  // ВАЖНО: env-seed на първия admin е в server.js СЛЕД bootstrap() — иначе
  // изпреварва копието на реалните users от orgs/1.db и то се скипва.
  console.log('users table ready');
}

module.exports = { runTenantMigrations, runControlMigrations };
