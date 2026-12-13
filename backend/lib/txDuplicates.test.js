const { sameCounterparty, findDuplicatePairs, dedupeAcrossImports, cardKey, sameMovementShifted, isAuthorization, authTwins } = require('./txDuplicates');

describe('един и същ платец', () => {
  it('различен регистър на кирилица (двата експорта на ProBanking)', () => {
    expect(sameCounterparty('ПЕТЯ ИЛИЕВА СТОЙКОВА', 'Петя Илиева Стойкова')).toBe(true);
  });
  it('празен контрагент (стар парсер) минава за същия', () => {
    expect(sameCounterparty('', 'Danaya Daneva')).toBe(true);
    expect(sameCounterparty(null, 'Emilia Ivanova')).toBe(true);
  });
  it('латиница/кирилица на същото име', () => {
    expect(sameCounterparty('DANAYA DANEVA', 'Даная Данева')).toBe(true);
  });
  it('различни хора не са същият', () => {
    expect(sameCounterparty('Danaya Daneva', 'Emilia Ivanova')).toBe(false);
  });
});

describe('двойки от двоен импорт', () => {
  const eur = (o) => ({ operation: 'Кт', currency: 'EUR', ...o });

  it('Даная: празен + с име, същата дата и сума → маха се празният', () => {
    const rows = [
      eur({ id: 10, дата: '2026-09-05', контрагент: '', сума: 153, property_id: 19, категория: 'наем' }),
      eur({ id: 40, дата: '2026-09-05', контрагент: 'Danaya Daneva', сума: 153, property_id: 19, категория: 'наем' }),
    ];
    const p = findDuplicatePairs(rows);
    expect(p).toHaveLength(1);
    expect(p[0].keep.id).toBe(40);
    expect(p[0].drop.id).toBe(10);
  });

  it('Петя: главни / малки букви → остава по-новият', () => {
    const rows = [
      eur({ id: 11, дата: '2026-09-09', контрагент: 'ПЕТЯ ИЛИЕВА СТОЙКОВА', сума: 37, property_id: 5, категория: 'наем' }),
      eur({ id: 41, дата: '2026-09-09', контрагент: 'Петя Илиева Стойкова', сума: 37, property_id: 5, категория: 'наем' }),
    ];
    const p = findDuplicatePairs(rows);
    expect(p).toHaveLength(1);
    expect(p[0].keep.id).toBe(41);
    expect(p[0].drop.id).toBe(11);
  });

  it('еднакво записани = реални отделни преводи (наем + депозит) → не се пипат', () => {
    const rows = [
      eur({ id: 1, дата: '2026-09-01', контрагент: 'ILIYA GEORGIEV', сума: 170, property_id: 7, категория: 'наем' }),
      eur({ id: 2, дата: '2026-09-01', контрагент: 'ILIYA GEORGIEV', сума: 170, property_id: 7, категория: 'депозит_получен' }),
    ];
    expect(findDuplicatePairs(rows)).toHaveLength(0);
  });

  it('различна сума или дата → не е дубликат', () => {
    const rows = [
      eur({ id: 1, дата: '2026-09-05', контрагент: '', сума: 153 }),
      eur({ id: 2, дата: '2026-09-05', контрагент: 'Danaya Daneva', сума: 150 }),
      eur({ id: 3, дата: '2026-09-06', контрагент: 'Danaya Daneva', сума: 153 }),
    ];
    expect(findDuplicatePairs(rows)).toHaveLength(0);
  });

  it('BGN и EUR запис на същия превод (курс 1.95583)', () => {
    const rows = [
      { id: 1, дата: '2025-11-03', operation: 'Кт', контрагент: '', сума: 195.58, currency: 'BGN' },
      { id: 2, дата: '2025-11-03', operation: 'Кт', контрагент: 'Rosen Kozovski', сума: 100, currency: 'EUR' },
    ];
    const p = findDuplicatePairs(rows);
    expect(p).toHaveLength(1);
    expect(p[0].drop.id).toBe(1);
  });

  it('троен запис: празен + главни + малки → две двойки, остава един', () => {
    const rows = [
      eur({ id: 1, дата: '2026-09-04', контрагент: '', сума: 30 }),
      eur({ id: 2, дата: '2026-09-04', контрагент: 'ИВАНОВА ЕМИЛИЯ', сума: 30 }),
      eur({ id: 3, дата: '2026-09-04', контрагент: 'Иванова Емилия', сума: 30, property_id: 3 }),
    ];
    const p = findDuplicatePairs(rows);
    expect(p.map(x => x.drop.id).sort()).toEqual([1, 2]);
    expect(p.every(x => x.keep.id === 3)).toBe(true);
  });

  it('Дт (разходи) също се хващат', () => {
    const rows = [
      { id: 1, дата: '2026-09-02', operation: 'Дт', контрагент: '', сума: 48.2, currency: 'EUR' },
      { id: 2, дата: '2026-09-02', operation: 'Дт', контрагент: 'ЕЛЕКТРОХОЛД ПРОДАЖБИ', сума: 48.2, currency: 'EUR' },
    ];
    expect(findDuplicatePairs(rows)).toHaveLength(1);
  });
});

// Дубликати между импортите (годишният отчет и салдата по сметки).
// 13.12.2026: xlsx с „Дата и час" внесе 72 движения, които вече бяха от PDF-а
// с вальора си — картовите плащания се разминават с 1–4 дни.
describe('дубликати между импортите', () => {
  const t = (id, session_id, дата, сума, o = {}) =>
    ({ id, session_id, дата, сума, operation: 'Дт', контрагент: 'IKEA', основание: 'ПОС', currency: 'EUR', ...o });

  it('същото плащане от две сесии, до 3 дни разлика и различно основание → един път', () => {
    const r = dedupeAcrossImports([t(1, 1, '2026-11-17', 80), t(2, 2, '2026-11-19', 80, { основание: 'ПОС плащане 80.00 EUR' })]);
    expect(r.unique.map(x => x.id)).toEqual([1]);
    expect(r.duplicates).toBe(1);
    expect(r.duplicates_amount).toBe(80);
  });

  it('в една и съща сесия две еднакви плащания са истински', () => {
    expect(dedupeAcrossImports([t(1, 1, '2026-11-17', 80), t(2, 1, '2026-11-17', 80)]).unique).toHaveLength(2);
  });

  it('повече от 3 дни разлика → различни плащания', () => {
    expect(dedupeAcrossImports([t(1, 1, '2026-11-10', 80), t(2, 2, '2026-11-17', 80, { основание: 'друго' })]).unique).toHaveLength(2);
  });

  it('ръчните записи без сесия никога не са дубликат', () => {
    expect(dedupeAcrossImports([t(1, null, '2026-11-17', 80), t(2, 2, '2026-11-17', 80)]).unique).toHaveLength(2);
  });

  it('сумата на дубликатите е в евро (лев до 2026)', () => {
    const r = dedupeAcrossImports([t(1, 1, '2025-11-17', 195.583, { currency: 'BGN' }), t(2, 2, '2025-11-18', 195.583, { currency: 'BGN', основание: 'x' })]);
    expect(r.duplicates_amount).toBeCloseTo(100, 6);
  });
});

// 13.12.2026: PDF за 01.09–13.12 внесе втори път 250 движения, вече дошли от
// xlsx — датата е изместена (плащане ↔ осчетоводяване), текстът срязан другояче.
// Низовете са реални (ProBanking, двата формата).
describe('същото движение от друг формат (проверката при импорт)', () => {
  const PDF_PARADISE = 'ПОС плащане 1.00 EUR 85634501 PARAD ISE CENTER SOFIA 4260***6423 20.09. 2026 Курс:1.000000';
  const XLSX_PARADISE = 'Транзакции с Карти.;ПОС плащане 1.00 EUR 85634501 PARAD|ISE CENTER SOFIA 4260***6423 20.09.|2026 Курс:1.000000';
  const XLSX_PARADISE_2 = 'Транзакции с Карти.;ПОС плащане 1.00 EUR 85634502 PARAD|ISE CENTER SOFIA 4260***6423 24.09.|2026 Курс:1.000000';
  const row = (дата, основание, контрагент = '') => ({ дата, основание, контрагент });

  it('ключ на картата: един и същ в PDF и xlsx', () => {
    expect(cardKey(PDF_PARADISE)).toBe('6423|20.09.2026|1.00EUR');
    expect(cardKey(XLSX_PARADISE)).toBe('6423|20.09.2026|1.00EUR');
  });

  it('ключ: теглене от банкомат и авторизация с „Karta ***4208"', () => {
    expect(cardKey('Транзакции с Карти.;ATM теглене 2000.00 EUR A2800072 PR|OCREDIT BANK SOFIA 4260***6423 24.0|9.2026 21:20:53'))
      .toBe('6423|24.09.2026|2000.00EUR');
    expect(cardKey('Авторизация: ПОС Плащане 54.40 EUR TECHNOPOLIS BULGARIA EA SOFIYA BG Karta ***4208 12.12.2026 14:58:38'))
      .toBe('4208|12.12.2026|54.40EUR');
  });

  it('ключ: опашката на предишния ред в началото (PDF) не обърква датата', () => {
    expect(cardKey('23:36 Курс:1.000000Транзакции с Карти. ATM теглене 400.00 EUR RFIB0063 FIB _ATM_RFIB0063 4260***6423 23.10.20 26 14:23:3'))
      .toBe('6423|23.10.2026|400.00EUR');
  });

  it('ключ: преводите нямат', () => {
    expect(cardKey('ПОГАСЯВАНЕ ЛИХВА - 902-1212686/22.03.24')).toBeNull();
    expect(cardKey('')).toBeNull();
  });

  it('карта: денят на плащането (PDF) ↔ денят на осчетоводяване (xlsx), различно име → същото', () => {
    expect(sameMovementShifted(row('2026-09-23', XLSX_PARADISE, 'PARAD ISE CENTER'), row('2026-09-20', PDF_PARADISE, 'PARAD ISE CENTER SOFIA'))).toBe(true);
  });

  it('карта: друго плащане в същия магазин (друг ден) → различно', () => {
    expect(sameMovementShifted(row('2026-09-28', XLSX_PARADISE_2), row('2026-09-20', PDF_PARADISE))).toBe(false);
  });

  it('карта: друга карта → различно', () => {
    expect(sameMovementShifted(row('2026-09-21', XLSX_PARADISE.replace('6423', '4208')), row('2026-09-20', PDF_PARADISE))).toBe(false);
  });

  it('превод: неделя 20.09 (PDF) ↔ понеделник 21.09 (xlsx), PDF-ът е срязал основанието → същото', () => {
    expect(sameMovementShifted(
      row('2026-09-21', 'ПОГАСЯВАНЕ НА КРЕДИТ;ПОГАСЯВАНЕ ГЛАВНИЦА - 902-1231532/27.11.24'),
      row('2026-09-20', 'ПОГАСЯВАНЕ ГЛАВНИЦА - 902-'))).toBe(true);
  });

  it('такса: еднакъв текст в различни дни → две такси', () => {
    expect(sameMovementShifted(row('2026-09-30', 'МЕСЕЧНА ТАКСА РС'), row('2026-10-01', 'МЕСЕЧНА ТАКСА РС'))).toBe(false);
  });

  it('превод: друг получател → различно', () => {
    expect(sameMovementShifted(
      row('2026-12-05', ';МЕСЕЧНА ТАКСА СЧЕТОВОДНО ОБСЛУЖВАНЕ|ПОЛУЧАТЕЛ: Н.Д.А.ТАКС КОНСУЛТ ЕООД', 'Н.Д.А.ТАКС КОНСУЛТ ЕООД'),
      row('2026-12-07', 'МЕСЕЧНА ТАКСА СЧЕТОВОДНО ОБСЛУЖВАНЕ', 'ДРУГА ФИРМА ООД'))).toBe(false);
  });

  it('превод: повече от 3 дни разлика → различно', () => {
    expect(sameMovementShifted(
      row('2026-09-25', 'ПОГАСЯВАНЕ НА КРЕДИТ;ПОГАСЯВАНЕ ЛИХВА - 902-1212686/22.03.24'),
      row('2026-09-20', 'ПОГАСЯВАНЕ ЛИХВА - 902-1212686/22.03.24'))).toBe(false);
  });
});

// xlsx пази „Авторизация: …" и след осчетоводяването → два реда за едно плащане.
describe('авторизация + окончателен ред в един файл', () => {
  const AUTH = { дата: '2026-09-12', вальор: '2026-09-14', operation: 'Дт', сума: 2108, currency: 'EUR', контрагент: '',
    основание: 'Авторизация: ЛЕА ИВОВА ЛАЗАРОВА - УЧЕБНА ТАКСА ЗА 1ВИ СРОК 2026 Г. - 2027|Получател: АМЕРИКАНСКИ КОЛЕЖ' };
  const FINAL = { дата: '2026-09-12', вальор: '2026-09-12', operation: 'Дт', сума: 2108, currency: 'EUR', контрагент: 'АМЕРИКАНСКИ КОЛЕЖ В СОФИЯ',
    основание: ';ЛЕА ИВОВА ЛАЗАРОВА - УЧЕБНА ТАКСА ЗА 1ВИ СРОК 2026 Г. - 2027|ПОЛУЧАТЕЛ: АМЕРИКАНСКИ КОЛЕЖ В СОФИЯ' };
  const PENDING = { дата: '2026-12-11', operation: 'Дт', сума: 2, currency: 'EUR', контрагент: '',
    основание: 'Авторизация:  ПОС Плащане 2.00 EUR GELATO CLOUD  SOFIYA BG Karta ***6423 11.12.2026 10:22:14' };

  it('разпознава авторизацията', () => {
    expect(isAuthorization(AUTH.основание)).toBe(true);
    expect(isAuthorization('Отмяна на авторизация:  ПОС Плащане 0.20 EUR')).toBe(false);
    expect(isAuthorization(FINAL.основание)).toBe(false);
  });

  it('авторизация с окончателен ред в същия файл → само авторизацията се пропуска', () => {
    const a = { ...AUTH }, f = { ...FINAL };
    expect([...authTwins([a, f])]).toEqual([a]);
  });

  it('чакаща авторизация без окончателен ред → остава', () => {
    expect(authTwins([{ ...PENDING }, { ...FINAL }]).size).toBe(0);
  });

  it('в различни файлове → не са двойка тук (сравнява ги проверката между файловете)', () => {
    expect(authTwins([{ ...AUTH, source_file: '0:a.xlsx' }, { ...FINAL, source_file: '1:b.xlsx' }]).size).toBe(0);
  });

  it('авторизацията от стар импорт ↔ окончателният превод 2 дни по-късно → същото движение', () => {
    expect(sameMovementShifted({ ...AUTH, дата: '2026-09-12' }, { ...FINAL, дата: '2026-09-14' })).toBe(true);
  });
});
