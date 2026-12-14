// Къде отидоха парите — разбивка по месец на движенията по сметките от „Събрани пари“.
//
// Повод (14.12.2026, Иво): „Искам да ги разбиваме детайлно и да знам всяко нещо
// за какво съм похарчил“. Импортът дава на картовите плащания само „разход_друг“
// (62 плащания в ноември) — не казва храна, сметки или пътуване, а нотариусът за
// земята и златото изглеждаха като харчене.
//
// Кои движения: банковите сметки, които се броят в „Събрани пари“ (без
// изключените, без двойните импорти — както lib/savingsHistory), по дата на
// осчетоводяване (вальор, ако има). Превод между две такива сметки не е нито
// приход, нито разход. Върнато плащане („Отмяна на авторизация“) намалява
// разхода при търговеца, не е приход.
//
// Групата на всяко плащане — първото, което важи:
//   1. ръчна група за това плащане (spend_tags) — „Top Gold = злато“;
//   2. превод между моите сметки;
//   3. точна категория от импорта (вноска, ремонт, инвестиция, заем към Скай…);
//   4. правило за търговеца (spend_rules) — „винаги храна“;
//   5. имот / злато / акции по текста — имущество, който и да е платил;
//   6. фирмен разход → „Фирмата“;
//   7. по името на търговеца (LIDL → храна, WIZZ AIR → пътуване…);
//   8. теглене в брой; иначе „Без група“ — да се попита.
// Нищо тук не пипа transactions.категория — счетоводството не се променя.

const { computeAccountBalances, toEurAt } = require('./accountBalances');
const { dedupeAcrossImports } = require('./txDuplicates');
const { loadExclude, bankLabel } = require('./savingsSummary');

const r2 = n => Math.round((Number(n) || 0) * 100) / 100;
const effDate = t => String(t.вальор || t.дата || '').slice(0, 10);
// Главни букви, без „|“ (банката пренася реда там, където падне) и без знаци.
const squash = s => String(s || '').replace(/\|/g, '').toUpperCase().replace(/[^A-Z0-9А-Я]+/g, '');

const KINDS = [
  { ключ: 'живот', етикет: 'Разходи за живот' },
  { ключ: 'кредити', етикет: 'Вноски по кредити' },
  { ключ: 'фирма', етикет: 'Фирмата' },
  { ключ: 'имущество', етикет: 'Вложено в имущество', бележка: 'не е изхарчено — превърнато в имот, злато или акции' },
  { ключ: 'прехвърлено', етикет: 'Прехвърлено', бележка: 'към мои други сметки и към Скай — парите са мои' },
];

const GROUPS = [
  { ключ: 'храна', етикет: 'Храна и магазини', вид: 'живот', иконка: '🛒' },
  { ключ: 'заведения', етикет: 'Заведения и кафе', вид: 'живот', иконка: '☕' },
  { ключ: 'сметки', етикет: 'Сметки за дома', вид: 'живот', иконка: '💡' },
  { ключ: 'пътуване', етикет: 'Пътувания', вид: 'живот', иконка: '✈️' },
  { ключ: 'здраве', етикет: 'Здраве и аптеки', вид: 'живот', иконка: '💊' },
  { ключ: 'деца', етикет: 'Деца и училище', вид: 'живот', иконка: '🎒' },
  { ключ: 'дрехи', етикет: 'Дрехи и обувки', вид: 'живот', иконка: '👕' },
  { ключ: 'дом', етикет: 'Дом и техника', вид: 'живот', иконка: '🛋️' },
  { ключ: 'кола', етикет: 'Кола и гориво', вид: 'живот', иконка: '⛽' },
  { ключ: 'козметика', етикет: 'Козметика и грижа', вид: 'живот', иконка: '💄' },
  { ключ: 'абонаменти', етикет: 'Абонаменти', вид: 'живот', иконка: '🔁' },
  { ключ: 'куриери', етикет: 'Куриери', вид: 'живот', иконка: '📦' },
  { ключ: 'развлечения', етикет: 'Развлечения', вид: 'живот', иконка: '🎟️' },
  { ключ: 'подаръци', етикет: 'Подаръци', вид: 'живот', иконка: '🎁' },
  { ключ: 'данъци', етикет: 'Данъци и такси', вид: 'живот', иконка: '🧾' },
  { ключ: 'банка', етикет: 'Банкови такси', вид: 'живот', иконка: '🏦' },
  { ключ: 'кеш', етикет: 'Теглене в брой', вид: 'живот', иконка: '💵' },
  { ключ: 'друго', етикет: 'Без група', вид: 'живот', иконка: '❓' },
  { ключ: 'кредит', етикет: 'Вноски по кредити', вид: 'кредити', иконка: '🏦' },
  { ключ: 'фирма', етикет: 'Разходи на фирмата', вид: 'фирма', иконка: '🏢' },
  { ключ: 'имоти', етикет: 'Имоти: покупка, нотариус, такси', вид: 'имущество', иконка: '🏠' },
  { ключ: 'ремонт', етикет: 'Ремонт на имоти', вид: 'имущество', иконка: '🧱' },
  { ключ: 'злато', етикет: 'Злато и сребро', вид: 'имущество', иконка: '🥇' },
  { ключ: 'инвестиции', етикет: 'Акции и фондове', вид: 'имущество', иконка: '📈' },
  { ключ: 'към_мои', етикет: 'Към мои други сметки', вид: 'прехвърлено', иконка: '↔️' },
  { ключ: 'заем_скай', етикет: 'Заем към Скай Кепитъл', вид: 'прехвърлено', иконка: '🤝' },
];
const GROUP = Object.fromEntries(GROUPS.map(g => [g.ключ, g]));

// Точни категории от импорта (стъпка 3). Общите (разход_друг, друго_лично,
// разход) не казват нищо — за тях решават следващите стъпки.
const BY_CATEGORY = {
  'вноска': 'кредит', 'ремонт': 'ремонт', 'ремонт д': 'дом', 'заем_sky': 'заем_скай',
  'обучение_деца': 'деца', 'храна': 'храна', 'здраве': 'здраве', 'почивка': 'пътуване',
  'благородни метали': 'злато', 'инвестиция': 'инвестиции', 'теглене_кеш_за_гърците': 'кеш',
  'масло_мотор': 'кола', 'данък_по_чл.50': 'данъци',
};

// Имущество по текста (стъпка 5) — важи и за фирмената сметка.
const ASSET_WORDS = [
  ['злато', ['TOPGOLD', 'TAVEX', 'AURUM', 'ЗЛАТО', 'ЗЛАТНИ', 'GOLDBAR', 'БЛАГОРОДНИМЕТАЛИ']],
  ['имоти', ['НОТАРИ', 'NOTARI', 'NOTARY', 'АГЕНЦИЯПОВПИСВАНИЯТА', 'ИМОТЕНРЕГИСТЪР', 'КАДАСТЪР']],
  ['инвестиции', ['TRADING212', 'INTERACTIVEBROKERS', 'BINANCE', 'COINBASE', 'KRAKEN', 'ETORO', 'DEGIRO']],
];
const PROPERTY_WORDS = ['АПАРТАМЕНТ', 'ИМОТ', 'НОТАРИ', 'КАПАРО', 'ПРЕДВАРИТЕЛЕНДОГОВОР'];

// По името на търговеца (стъпка 7). Подредбата има значение: по-тясното — първо.
const MERCHANT_WORDS = [
  ['данъци', ['НАЦИОНАЛНААГЕНЦИЯЗАПРИХОДИТЕ', 'ДАНЪК', 'ТАКСАСМЕТ', 'СТОЛИЧНАОБЩИНА', 'ГЛОБА']],
  ['сметки', ['EPAYELECTRI', 'ELECTRICITY', 'ELEKTROHOLD', 'ЕЛЕКТРОХОЛД', 'ENERGOPRO', 'ЕНЕРГОПРО', 'EVNBULGARIA',
    'ЕВНБЪЛГАРИЯ', 'CEZRAZPREDELENIE', 'SOFIISKAVODA', 'SOFIYSKAVODA', 'СОФИЙСКАВОДА', 'GASHEATING', 'TOPLOFIKA',
    'ТОПЛОФИКАЦИЯ', 'OVERGAZ', 'ОВЕРГАЗ', 'CITYGAS', 'СИТИГАЗ', 'EPAYMOBILE', 'EPAYINTERNET', 'EPAYUTILITIES',
    'A1BULGARIA', 'YETTEL', 'VIVACOM', 'ВИВАКОМ', 'TELENOR', 'ЕТАЖНАСОБСТВЕНОСТ', 'ДОМОУПРАВИТЕЛ']],
  ['пътуване', ['WIZZ', 'RYANAIR', 'LUFTHANSA', 'AEGEAN', 'BULGARIAAIR', 'AIRFRANCE', 'TURKISHAIR', 'EASYJET', 'BOOKINGCOM',
    'AIRBNB', 'HOTEL', 'ХОТЕЛ', 'RESORT', 'CARHIRE', 'RENTACAR', 'HERTZ', 'SIXT', 'EUROPCAR', 'AEROPORT', 'AIRPORT',
    'DUTYFREE', 'PARISDUTY', 'FLIXBUS', 'TRENITALIA', 'БДЖ']],
  ['здраве', ['APTEK', 'АПТЕК', 'FARMA', 'ФАРМА', 'PHARM', 'SOPHARMA', 'SUBRA', 'MEDICAL', 'МЕДИЦИН', 'ЛАБОРАТОР',
    'БОЛНИЦА', 'CLINIC', 'КЛИНИКА', 'DENTAL', 'ДЕНТАЛ', 'СТОМАТ']],
  ['деца', ['УЧИЛИЩ', 'SCHOOL', 'КОЛЕЖ', 'COLLEGE', 'ЕЗИКОВ', 'ДЕТСКА', 'ДЕТСКИ', 'УЧЕБНАТАКСА']],
  ['храна', ['LIDL', 'BILLA', 'KAUFLAND', 'FANTASTICO', 'TMARKET', 'METROCASH', 'LEKSI', 'PENNYMARKET', 'CONAD',
    'CARREFOUR', 'EUROSPAR', 'MAGAZINZAMESO', 'MESO', 'PLODOVE', 'PEKARNA', 'BAKER', 'PANIFICIO', 'ЛИДЛ', 'БИЛЛА',
    'КАУФЛАНД', 'МЕСО', 'ПЛОДОВЕ', 'ПЕКАРНА']],
  ['заведения', ['RESTAURANT', 'RESTORANT', 'RISTORANTE', 'PIZZ', 'TRATTORIA', 'OSTERIA', 'CAFE', 'CAFFE', 'COFFEE',
    'KAFE', 'KFC', 'MCDONALD', 'STARBUCKS', 'BURGER', 'BRIOCHE', 'GELAT', 'GELO', 'BISTRO', 'TAVERN', 'МЕХАНА',
    'РЕСТОРАНТ', 'КАФЕ']],
  ['дрехи', ['ZARA', 'NIKE', 'ADIDAS', 'OUTLET', 'RESERVED', 'LCWAIKIKI', 'MANGO', 'PULLBEAR', 'BERSHKA',
    'STRADIVARIUS', 'DEFACTO', 'DEICHMANN', 'PUMA', 'SPORTDEPOT', 'DECATHLON', 'DEKATLON', 'UNDERARMOUR']],
  ['дом', ['BRICOLAGE', 'PRAKTIKER', 'PRAKTIS', 'IKEA', 'JUMBO', 'TEHNOMARKET', 'TECHNOMARKET', 'TECHNOPOLIS',
    'TEHNOPOLIS', 'ZORA', 'EMAG', 'JYSK', 'MOMAX', 'ПРАКТИКЕР']],
  ['кола', ['SHELL', 'OMV', 'LUKOIL', 'ROMPETROL', 'PETROL', 'GAZPROM', 'ВИНЕТКА', 'BGTOLL', 'ПАРКИНГ', 'PARKING',
    'АВТОСЕРВИЗ', 'AUTOSERVIZ']],
  ['козметика', ['NOTINO', 'DMDROGERIE', 'LILLY', 'DOUGLAS', 'SEPHORA', 'ФРИЗЬОР', 'BARBER']],
  ['абонаменти', ['NETFLIX', 'SPOTIFY', 'APPLECOMBILL', 'YOUTUBE', 'MICROSOFT', 'ANTHROPIC', 'OPENAI', 'CHATGPT',
    'DISNEY', 'HBOMAX', 'GOOGLE']],
  ['куриери', ['SPEEDY', 'SPIDI', 'ECONT', 'EKONT', 'ЕКОНТ', 'СПИДИ', 'BOXNOW']],
  ['банка', ['МЕСЕЧНАТАКСА', 'ТАКСАОБСЛУЖВАНЕ', 'КОМИСИОНН', 'БАНКОВАТАКСА']],
];
// Същото, но в цялото основание — само думи, които не се срещат в имена на хора
// („ANGELOV“ съдържа GELO, затова заведенията се търсят само в името).
const TEXT_WORDS = [
  ['данъци', ['НАЦИОНАЛНААГЕНЦИЯЗАПРИХОДИТЕ', 'ДАНЪК', 'ТАКСАСМЕТ', 'ГЛОБА']],
  ['деца', ['УЧЕБНАТАКСА', 'ТАКСАЗАОБУЧЕНИЕ', 'УЧИЛИЩ', 'КОЛЕЖ']],
  ['сметки', ['EPAYELECTRI', 'GASHEATING', 'SOFIISKAVODA', 'EPAYMOBILE', 'EPAYINTERNET', 'EPAYUTILITIES']],
  ['банка', ['МЕСЕЧНАТАКСА', 'ТАКСАОБСЛУЖВАНЕ', 'БАНКОВАТАКСА']],
];

// Хубави имена за плащанията през ePay — банката пише „ePay Gas, Heating_PCI“.
const PRETTY = [
  ['EPAYELECTRI', 'Ток (през ePay)'],
  ['EPAYGASHEATING', 'Газ / отопление (през ePay)'],
  ['SOFIISKAVODA', 'Софийска вода'],
  ['EPAYMOBILE', 'Мобилен телефон (през ePay)'],
  ['EPAYINTERNET', 'Интернет (през ePay)'],
  ['EPAYUTILITIES', 'Комунални (през ePay)'],
];

const LEGAL = new Set(['EOOD', 'OOD', 'EAD', 'AD', 'ЕООД', 'ООД', 'ЕАД', 'АД', 'LTD', 'SRL', 'SRLS', 'SPA', 'GMBH', 'DAC',
  'SA', 'INC', 'LLC', 'EOO', 'ET', 'ЕТ']);
// Марките от списъка по-долу: „LIDL BALGARIYA EOOD VARNA“ и „OMV 1001 PLOVDIV“
// се събират под LIDL и OMV, каквото и да пише след тях.
const brandOf = first => MERCHANT_WORDS.some(([, words]) => words.includes(first)) ? first : null;
const CITY = new Set(['SOFIA', 'SOFIYA', 'СОФИЯ', 'BG', 'BGR', 'BULGARIA', 'BALGARIYA']);

// Името на търговеца от основанието. Форматите на ProCredit:
//   „Транзакции с Карти.;ПОС плащане 100.00 EUR T0000001 WIZ|Z AIR … 4000***0000 10.11.2026“
//   „Плащане /импринтер/ 60.00 EUR авт.код:123456-ePay electricity/Sofia/PAN:…“
//   „Отмяна на авторизация: ПОС Плащане 75.00 EUR ePay Utilities Sofia BG Karta ***0000“
const POS_RX = /ПОС\s*[Пп]лащане|авт\.код:|ATM\s*теглене/i;

function rawMerchant(t) {
  const osn = String(t.основание || '').replace(/\|/g, '');
  let name = null;
  if (/ATM\s*теглене|Теглене\s+(?:на\s+)?(?:пари|в\s+брой)|БАНКОМАТ/i.test(osn)) return 'Теглене от банкомат';
  const pos = osn.match(/ПОС\s*[Пп]лащане\s+[\d.,]+\s+(?:[A-Z]{3}\s+)?(?:[A-Z0-9]{8}\s+)?(.+)/);
  const imp = osn.match(/авт\.код:\s*\d+-([^/]+)/);
  // „ПОГАСЯВАНЕ НА КРЕДИТ;ПОГАСЯВАНЕ ЛИХВА - 902-1000001/01.01.24“ → всеки кредит отделно
  const loan = osn.match(/ПОГАСЯВАНЕ\s+(?:НА\s+)?(?:ГЛАВНИЦА|ЛИХВА)\s*-\s*([\d-]+)/i);
  if (loan) return `Кредит № ${loan[1]}`;
  if (pos) name = pos[1].split(/\s\d{4}\*{2,}|\*{3}\d{4}|\s\d{2}\.\d{2}\.\d{4}|Курс:|\sKarta\s|\sPAN:/i)[0];
  else if (imp) name = imp[1];
  else if (String(t.контрагент || '').trim()) name = t.контрагент;
  else name = osn.replace(/^Транзакции с Карти\.;?/i, '').split(/[;|]/)[0];
  return String(name || '').replace(/\s+/g, ' ').trim()
    .replace(/(\s+(Sofia|Sofiya|SOFIA|SOFIYA|София|BG))+$/i, '').trim();
}

function merchantName(t) {
  const name = rawMerchant(t);
  const sq = squash(name);
  const pretty = PRETTY.find(([k]) => sq.startsWith(k));
  return (pretty ? pretty[1] : name).slice(0, 60) || '(без име)';
}

// Ключ за групиране и за правилата: първите две смислени думи (без правна
// форма, град и кодове на резервации) — „LIDL BALGARIYA EOOD VARNA“ и
// „LIDL BALGARIYA EOOD“ са един търговец.
function merchantKey(name) {
  if (/^Кредит №/.test(name)) return String(name).toUpperCase();
  const words = String(name || '').toUpperCase().replace(/[^A-ZА-Я0-9&]+/g, ' ').split(' ').filter(Boolean)
    .filter(w => w.length > 1 && !LEGAL.has(w) && !CITY.has(w))
    .filter(w => !(/\d/.test(w) && (/[A-ZА-Я]/.test(w) || w.length >= 4)));
  if (words.length && brandOf(words[0])) return words[0];
  return words.slice(0, 2).join(' ') || String(name || '').toUpperCase().slice(0, 20);
}

const isRefund = t => t.operation === 'Кт' && /ОТМЯНА НА АВТОРИЗАЦИЯ|ВЪЗСТАНОВЕНА СУМА|REFUND|СТОРНО/i.test(String(t.основание || '').replace(/\|/g, ''));
const isCash = text => /ТЕГЛЕНЕ|БАНКОМАТ|CASHWITHDRAWAL|\bATM\b/.test(text);

// Думите се търсят САМО в началото на дума (после може да продължава през
// интервалите — „SOFIISKA VODA“ = SOFIISKAVODA): „GEORGI ANGELOV“ не е
// сладоледът GELO, „4315 SV OUTLET“ е OUTLET.
function wordStarts(s) {
  const w = String(s || '').replace(/\|/g, '').toUpperCase().split(/[^A-Z0-9А-Я]+/).filter(Boolean);
  return w.map((_, i) => w.slice(i).join(''));
}
const has = (cands, word) => cands.some(c => c.startsWith(word));
function findWords(cands, table) {
  for (const [g, words] of table) if (words.some(w => has(cands, w))) return g;
  return null;
}

// Групата на едно плащане (Дт или върнато плащане). Връща { група, източник }.
function classify(t, { tag, rule, internal, t212 } = {}) {
  if (tag?.група && GROUP[tag.група]) return { група: tag.група, източник: 'ръчно' };
  if (internal) return { група: 'вътрешно', източник: 'между сметките' };
  const raw = `${t.контрагент || ''} ${t.основание || ''}`.replace(/\|/g, '').toUpperCase();
  const all = wordStarts(raw);
  // При картовите плащания гледаме само търговеца: PDF-ът понякога лепи в
  // основанието опашката на предишния ред („…МЕСЕЧНА ТАКСА“ пред магазина).
  const merchant = rawMerchant(t);
  const mine = wordStarts(merchant);
  const isPos = POS_RX.test(String(t.основание || '').replace(/\|/g, ''));
  const text = isPos ? mine : all;
  // Trading 212 е в „Събрани пари“ → парите само сменят сметката.
  if (t212 && has(all, 'TRADING212')) return { група: 'към_мои', източник: 'в сбора' };
  const cat = BY_CATEGORY[t.категория];
  if (cat) {
    if (cat === 'инвестиции' && findWords(all, ASSET_WORDS.slice(0, 1))) return { група: 'злато', източник: 'категория' };
    if (cat === 'инвестиции' && PROPERTY_WORDS.some(w => has(all, w))) return { група: 'имоти', източник: 'категория' };
    return { група: cat, източник: 'категория' };
  }
  if (rule?.група && GROUP[rule.група]) return { група: rule.група, източник: 'правило' };
  const asset = findWords(text, ASSET_WORDS);
  if (asset) return { група: asset, източник: 'по текста' };
  if (t.scope === 'business') return { група: 'фирма', източник: 'фирмен' };
  const m = findWords(mine, MERCHANT_WORDS) || findWords(text, TEXT_WORDS);
  if (m) return { група: m, източник: 'търговец' };
  if (merchant === 'Теглене от банкомат' || (!isPos && isCash(raw))) return { група: 'кеш', източник: 'теглене' };
  if (/ЗАХРАНВАНЕ/.test(raw)) return { група: 'към_мои', източник: 'по текста' };
  return { група: 'друго', източник: 'няма' };
}

// Преводи между две сметки от сбора: Дт в едната и Кт в другата, същата сума,
// до 3 дни разлика. Връща множеството от id-тата на двете страни.
function internalPairs(tx) {
  const ids = new Set();
  const day = d => Date.parse(d + 'T00:00:00Z') / 864e5;
  const credits = tx.filter(t => t.operation === 'Кт' && !isRefund(t));
  for (const d of tx.filter(t => t.operation === 'Дт')) {
    const c = credits.find(k => !ids.has(k.id) && k.сметка !== d.сметка && Math.abs(k.eur - d.eur) < 0.01
      && Math.abs(day(k.дата) - day(d.дата)) <= 3);
    if (c) { ids.add(d.id); ids.add(c.id); }
  }
  return ids;
}

const INCOME_LABEL = {
  'заплата': 'Заплати', 'наем': 'Наеми', 'sky_capital': 'От Скай Кепитъл', 'управление': 'Договор за управление',
  'лихва_болгар': 'Болгар капитал', 'приход_друг': 'Други постъпления', 'депозит_получен': 'Депозити от наематели',
  'equity_inject': 'Внесено от мен', 'нап_ддс': 'От НАП', 'интернет': 'Интернет',
};

// Основанието без банковия шум: „ПОС плащане 20.00 EUR T0000012“, картата, „Курс:1.000000“.
const cleanText = s => String(s || '').replace(/\|/g, '').replace(/^Транзакции с Карти\.;?/i, '')
  .replace(/ПОС\s*[Пп]лащане\s+[\d.,]+\s+(?:[A-Z]{3}\s+)?(?:[A-Z0-9]{8}\s+)?/, '')
  .replace(/\d{4}\*{2,}\d*/g, '').replace(/\*{3}\d{4}/g, '').replace(/Курс:\s*[\d.]+/g, '')
  .replace(/\s+/g, ' ').trim().slice(0, 140);

// Чиста функция. tx = движенията на месеца [{id, дата, operation, eur, сметка, контрагент, основание, категория, scope}];
// tags = Map(tx_id → {група, бележка}); rules = [{id, ключ, група}].
function buildSpending({ month, tx = [], tags = new Map(), rules = [], accounts = [], months = [], t212InSavings = false }) {
  const ruleBy = new Map(rules.map(r => [r.ключ, r]));
  const internal = internalPairs(tx);
  const row = (t, extra) => ({
    id: t.id, дата: t.дата, сума: extra.сума, сметка: t.сметка, търговец: extra.търговец,
    текст: cleanText(t.основание),
    контрагент: t.контрагент || '', категория: t.категория || '', бележка: tags.get(t.id)?.бележка || '',
    група: extra.група, източник: extra.източник,
  });

  const outRows = [], inRows = [];
  let internalSum = 0;
  for (const t of tx) {
    const refund = isRefund(t);
    if (t.operation === 'Кт' && !refund) {
      if (internal.has(t.id)) continue;
      inRows.push(row(t, { сума: r2(t.eur), търговец: merchantName(t), група: t.категория || 'приход_друг', източник: 'категория' }));
      continue;
    }
    if (t.operation !== 'Дт' && !refund) continue;
    const name = merchantName(t);
    const key = merchantKey(name);
    const c = classify(t, { tag: tags.get(t.id), rule: ruleBy.get(key), internal: internal.has(t.id), t212: t212InSavings });
    if (c.група === 'вътрешно') { internalSum += t.eur; continue; }
    outRows.push({ ...row(t, { сума: r2(refund ? -t.eur : t.eur), търговец: name, група: c.група, източник: c.източник }), ключ: key, правило: ruleBy.get(key) || null });
  }

  // Излезли: вид → група → търговец → плащания.
  const byGroup = new Map();
  for (const r of outRows) {
    if (!byGroup.has(r.група)) byGroup.set(r.група, new Map());
    const merchants = byGroup.get(r.група);
    if (!merchants.has(r.ключ)) merchants.set(r.ключ, { ключ: r.ключ, име: r.търговец, общо: 0, брой: 0, правило: r.правило ? { id: r.правило.id, група: r.правило.група } : null, редове: [] });
    const m = merchants.get(r.ключ);
    m.общо += r.сума; m.брой++; m.редове.push(r);
  }
  const groups = [...byGroup.entries()].map(([g, merchants]) => {
    const търговци = [...merchants.values()]
      .map(m => ({ ...m, общо: r2(m.общо), редове: m.редове.sort((a, b) => b.сума - a.сума).map(({ правило, ключ, ...x }) => x) }))
      .sort((a, b) => b.общо - a.общо);
    return { ...GROUP[g], общо: r2(търговци.reduce((s, m) => s + m.общо, 0)), брой: търговци.reduce((s, m) => s + m.брой, 0), търговци };
  });
  const видове = KINDS.map(k => {
    const gs = groups.filter(g => g.вид === k.ключ).sort((a, b) => b.общо - a.общо);
    return { ...k, общо: r2(gs.reduce((s, g) => s + g.общо, 0)), групи: gs };
  }).filter(k => k.групи.length);

  // Влезли: по категорията от импорта.
  const inBy = new Map();
  for (const r of inRows) {
    if (!inBy.has(r.група)) inBy.set(r.група, { ключ: r.група, етикет: INCOME_LABEL[r.група] || r.група, общо: 0, брой: 0, редове: [] });
    const g = inBy.get(r.група); g.общо += r.сума; g.брой++; g.редове.push(r);
  }
  const влезли = [...inBy.values()].map(g => ({ ...g, общо: r2(g.общо), редове: g.редове.sort((a, b) => b.сума - a.сума) }))
    .sort((a, b) => b.общо - a.общо);

  const outTotal = r2(outRows.reduce((s, r) => s + r.сума, 0));
  const inTotal = r2(inRows.reduce((s, r) => s + r.сума, 0));
  const unknown = outRows.filter(r => r.група === 'друго');
  return {
    месец: month, месеци: months, сметки: accounts,
    влезли: { общо: inTotal, групи: влезли },
    излезли: { общо: outTotal, видове },
    остана: r2(inTotal - outTotal),
    за_живот: r2(видове.find(k => k.ключ === 'живот')?.общо || 0),
    вътрешни: { брой: internal.size, сума: r2(internalSum) },
    без_група: { брой: unknown.length, общо: r2(unknown.reduce((s, r) => s + r.сума, 0)) },
    групи: GROUPS, видове_всички: KINDS,
  };
}

function ensureSpendTables(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS spend_tags (
    tx_id INTEGER PRIMARY KEY,
    група TEXT,
    бележка TEXT,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS spend_rules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ключ TEXT NOT NULL UNIQUE,
    име TEXT,
    група TEXT NOT NULL,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
  )`);
}

// Зарежда месеца от базата — същите сметки и същото чистене на двойните импорти като „Събрани пари“.
function spendingForMonth(db, { month, now = new Date() } = {}) {
  ensureSpendTables(db);
  const balances = computeAccountBalances(db, now);
  const ex = new Set(loadExclude(db));
  const accounts = (balances?.акаунти || []).filter(a => a.balance != null && !ex.has(`bank:${a.iban}`));
  const sessions = db.prepare('SELECT id, account_iban FROM import_sessions WHERE account_iban IS NOT NULL').all();

  const tx = [], monthSet = new Set();
  for (const a of accounts) {
    const ids = sessions.filter(s => s.account_iban === a.iban).map(s => s.id);
    if (!ids.length) continue;
    const rows = db.prepare(`SELECT id, session_id, дата, вальор, operation, сума, currency, контрагент, основание, месец, категория, scope
      FROM transactions WHERE session_id IN (${ids.map(() => '?').join(',')})`).all(...ids)
      .map(t => ({ ...t, дата: effDate(t) }))
      .sort((x, y) => x.дата.localeCompare(y.дата) || x.id - y.id);
    const { unique } = dedupeAcrossImports(rows);
    const label = bankLabel(a.iban, a.scope);
    for (const t of unique) {
      monthSet.add(t.дата.slice(0, 7));
      if (t.дата.slice(0, 7) !== month) continue;
      tx.push({ ...t, eur: toEurAt(t.сума, t.currency, t.дата), сметка: label });
    }
  }
  const tags = new Map();
  if (tx.length) {
    const rows = db.prepare(`SELECT tx_id, група, бележка FROM spend_tags WHERE tx_id IN (${tx.map(() => '?').join(',')})`).all(...tx.map(t => t.id));
    for (const r of rows) tags.set(r.tx_id, r);
  }
  const rules = db.prepare('SELECT id, ключ, име, група FROM spend_rules').all();
  return buildSpending({
    month, tx, tags, rules,
    accounts: accounts.map(a => bankLabel(a.iban, a.scope)),
    months: [...monthSet].filter(Boolean).sort().reverse(),
    t212InSavings: !ex.has('t212'),
  });
}

module.exports = { buildSpending, spendingForMonth, ensureSpendTables, classify, merchantName, merchantKey, internalPairs, GROUPS, KINDS };
