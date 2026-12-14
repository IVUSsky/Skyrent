// Къде отидоха парите: името на търговеца, групата на плащането, сборовете по месец.
const { merchantName, merchantKey, classify, buildSpending, internalPairs } = require('./spending');

const pos = (amount, rest) => `Транзакции с Карти.;ПОС плащане ${amount} EUR ${rest}`;
const tx = (o) => ({ id: 1, дата: '2026-11-10', operation: 'Дт', eur: 10, сметка: 'A', контрагент: '', основание: '', категория: 'разход_друг', scope: 'personal', ...o });

describe('името на търговеца', () => {
  it('картово плащане: „|“ от пренасянето се маха, картата и датата отпадат', () => {
    expect(merchantName(tx({ основание: pos('100.00', 'T0000001 WIZ|Z AIR 0000000ABCDEF WIZZAIR.COM/| 4000***0000 10.11.2026') })))
      .toBe('WIZZ AIR 0000000ABCDEF WIZZAIR.COM/');
    expect(merchantName(tx({ основание: pos('50.00', 'T0000002 Top| Gold Sofia 4000***0000 04.11.2026 |') }))).toBe('Top Gold');
  });
  it('ePay — с човешко име', () => {
    expect(merchantName(tx({ основание: 'Плащане /импринтер/ 60.00 EUR авт.код:123456-ePay electricity/Sofia/PAN:5000****000' })))
      .toBe('Ток (през ePay)');
    expect(merchantName(tx({ основание: pos('80.00', 'T0000003 ePa|y Gas, Heating_PCI Sofia 4000***000|0 17.11.2026') })))
      .toBe('Газ / отопление (през ePay)');
    expect(merchantName(tx({ основание: pos('30.00', 'T0000004 SOFIISKA VODA EPAY Sofia 4000***0000') }))).toBe('Софийска вода');
  });
  it('вноска по кредит — всеки договор отделно; банкомат; превод — контрагентът', () => {
    expect(merchantName(tx({ основание: 'ПОГАСЯВАНЕ НА КРЕДИТ;ПОГАСЯВАНЕ ЛИХВА - 902-1000001/01.01.24' }))).toBe('Кредит № 902-1000001');
    expect(merchantName(tx({ основание: 'ATM теглене 400.00 EUR T0000013 BANK_ATM_00001 4000***0000' }))).toBe('Теглене от банкомат');
    expect(merchantName(tx({ контрагент: 'ЕЗИКОВ ЦЕНТЪР', основание: 'ТАКСА НОЕМВРИ|ПОЛУЧАТЕЛ: ЕЗИКОВ ЦЕНТЪР' }))).toBe('ЕЗИКОВ ЦЕНТЪР');
  });
  it('ключът събира един търговец от различни градове и записи', () => {
    expect(merchantKey('LIDL BALGARIYA EOOD VARNA')).toBe('LIDL');
    expect(merchantKey('LIDL BALGARIYA EOOD')).toBe('LIDL');
    expect(merchantKey('OMV 1001 PLOVDIV Plovdiv')).toBe(merchantKey('OMV 1002 VARNA'));
    expect(merchantKey('1234 SV OUTLET EXTRA')).toBe('SV OUTLET');
    expect(merchantKey('А.Б.В.ТАКС КОНСУЛТ ЕООД')).toBe('ТАКС КОНСУЛТ');
    expect(merchantKey('Кредит № 902-1000001')).not.toBe(merchantKey('Кредит № 902-1000002'));
  });
});

describe('групата на плащането', () => {
  const g = (t, o) => classify(tx(t), o).група;
  it('по търговеца: храна, сметки, пътуване, здраве', () => {
    expect(g({ основание: pos('40.00', 'T0000005 LID|L BALGARIYA EOOD SOFIYA 4000***0000') })).toBe('храна');
    expect(g({ основание: pos('80.00', 'T0000003 ePay Gas, Heating_PCI Sofia 4000***0000') })).toBe('сметки');
    expect(g({ основание: pos('100.00', 'T0000001 WIZZ AIR 0000000ABCDEF') })).toBe('пътуване');
    expect(g({ основание: pos('25.00', 'T0000007 APT|EKI REMEDIUM SOFIA EOO SOFIA 4000***0000') })).toBe('здраве');
  });
  it('златото и нотариусът са имущество — дори от фирмената сметка', () => {
    expect(g({ основание: pos('50.00', 'T0000002 Top Gold Sofia 4000***0000') })).toBe('злато');
    expect(g({ scope: 'business', основание: pos('300.00', 'T0000008 NOT|ARIUS PETAR GEORGIEV 4000***0000') })).toBe('имоти');
    expect(g({ scope: 'business', основание: pos('90.00', 'T0000009 TECHNOPOLIS BULGARIA EA') })).toBe('фирма');
  });
  it('точната категория от импорта е преди търговеца', () => {
    expect(g({ категория: 'вноска', основание: 'ПОГАСЯВАНЕ НА КРЕДИТ;ПОГАСЯВАНЕ ГЛАВНИЦА - 902-1000001/01.01.24' })).toBe('кредит');
    expect(g({ категория: 'ремонт', основание: 'ATM теглене 400.00 EUR' })).toBe('ремонт');
    expect(g({ категория: 'инвестиция', контрагент: 'ПЕТЪР ПЕТРОВ', основание: 'ЗА КУПУВАНЕ НА АПАРТАМЕНТ' })).toBe('имоти');
    expect(g({ категория: 'заем_sky', контрагент: 'СКАЙ КЕПИТЪЛ ООД' })).toBe('заем_скай');
  });
  it('ръчната група за плащането бие всичко; правилото за търговеца — вградените думи', () => {
    const lidl = { основание: pos('20.00', 'T0000005 LIDL BALGARIYA EOOD') };
    expect(classify(tx(lidl), { tag: { група: 'подаръци' } })).toEqual({ група: 'подаръци', източник: 'ръчно' });
    expect(classify(tx(lidl), { rule: { група: 'дом' } })).toEqual({ група: 'дом', източник: 'правило' });
    expect(classify(tx({ категория: 'вноска' }), { tag: { група: 'фирма' } }).група).toBe('фирма');
  });
  it('думите от основанието не хващат имена на хора и залепени редове', () => {
    // „ANGELOV“ съдържа GELO (сладолед) — преводът към човек остава без група
    expect(g({ контрагент: 'GEORGI ANGELOV', основание: 'ЗАЕМ' })).toBe('друго');
    // PDF-ът е залепил „МЕСЕЧНА ТАКСА“ от предишния ред пред картовото плащане
    expect(g({ основание: 'МЕСЕЧНА ТАКСА ' + pos('5.11', 'P5000001 MAGAZIN HRANI 4000***0000') })).toBe('друго');
    expect(g({ контрагент: 'ПРОКРЕДИТ', основание: 'МЕСЕЧНА ТАКСА' })).toBe('банка');
  });
  it('Trading 212: в „Събрани пари“ → прехвърлено, иначе акции', () => {
    const t = { категория: 'инвестиция', контрагент: 'TRADING 212 MARKETS LIMITED' };
    expect(g(t, { t212: true })).toBe('към_мои');
    expect(g(t, { t212: false })).toBe('инвестиции');
  });
  it('банкомат → теглене в брой; нищо познато → без група', () => {
    expect(g({ основание: 'ATM теглене 200.00 EUR T0000011 PROCREDIT BANK SOFIA 4000***0000' })).toBe('кеш');
    expect(g({ основание: pos('21.50', 'T0000010 MARIA PETROVA IVANOVA SOFIYA 4000***0000') })).toBe('друго');
  });
});

describe('месецът', () => {
  const rows = [
    tx({ id: 1, operation: 'Кт', eur: 15000, категория: 'заплата', контрагент: 'РАБОТОДАТЕЛ' }),
    tx({ id: 2, operation: 'Кт', eur: 1200, категория: 'наем', сметка: 'B', контрагент: 'НАЕМАТЕЛ' }),
    tx({ id: 3, eur: 130, основание: pos('130.00', 'T0000005 LIDL BALGARIYA EOOD') }),
    tx({ id: 4, eur: 70, основание: pos('70.00', 'T0000006 LIDL BALGARIYA EOOD VARNA') }),
    tx({ id: 5, eur: 50, основание: pos('50.00', 'T0000002 Top Gold') }),
    tx({ id: 6, eur: 21.5, основание: pos('21.50', 'T0000010 MARIA PETROVA IVANOVA') }),
    // превод от A към B — не е разход и не е приход
    tx({ id: 7, eur: 5000, дата: '2026-11-12', контрагент: 'СОБСТВЕНИК' }),
    tx({ id: 8, operation: 'Кт', eur: 5000, дата: '2026-11-13', сметка: 'B', контрагент: 'СОБСТВЕНИК', категория: 'приход_друг' }),
    // върнато плащане при Lidl — намалява храната, не е приход
    tx({ id: 9, operation: 'Кт', eur: 30, основание: 'Отмяна на авторизация: ПОС Плащане 30.00 EUR LIDL BALGARIYA EOOD Sofia BG Karta ***0000' }),
  ];

  it('преводът между двете сметки се хваща от двете страни', () => {
    expect([...internalPairs(rows)].sort()).toEqual([7, 8]);
  });

  it('сборове: влезли, излезли, остана; храната е нетна след върнатото', () => {
    const r = buildSpending({ month: '2026-11', tx: rows, tags: new Map([[6, { група: null, бележка: 'фризьор' }]]) });
    expect(r.влезли.общо).toBe(16200);
    expect(r.излезли.общо).toBe(130 + 70 + 50 + 21.5 - 30);
    expect(r.остана).toBe(16200 - 241.5);
    expect(r.вътрешни).toEqual({ брой: 2, сума: 5000 });
    const life = r.излезли.видове.find(k => k.ключ === 'живот');
    const food = life.групи.find(x => x.ключ === 'храна');
    expect(food.общо).toBe(170);
    expect(food.търговци).toHaveLength(1);            // двата Lidl — един търговец
    expect(food.търговци[0].брой).toBe(3);
    expect(r.излезли.видове.find(k => k.ключ === 'имущество').групи[0].ключ).toBe('злато');
    expect(r.за_живот).toBe(191.5);
    expect(r.без_група).toEqual({ брой: 1, общо: 21.5 });
    const unknown = life.групи.find(x => x.ключ === 'друго').търговци[0].редове[0];
    expect(unknown.бележка).toBe('фризьор');          // бележка без група — пак се вижда
    expect(r.влезли.групи.map(x => x.етикет)).toEqual(['Заплати', 'Наеми']);
  });

  it('правилото за търговеца мести всичките му плащания', () => {
    const r = buildSpending({ month: '2026-11', tx: rows, rules: [{ id: 1, ключ: 'MARIA PETROVA', група: 'козметика' }] });
    const life = r.излезли.видове.find(k => k.ключ === 'живот');
    expect(life.групи.find(x => x.ключ === 'козметика').търговци[0].правило).toEqual({ id: 1, група: 'козметика' });
    expect(r.без_група.брой).toBe(0);
  });
});
