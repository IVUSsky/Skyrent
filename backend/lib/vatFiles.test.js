// Четенето на файловете от НАП (lib/vatFiles.js) — със синтетични файлове.
const AdmZip = require('adm-zip');
const V = require('./vatFiles');
const { napFiles, VAT } = require('./vatTestFixtures.test-helper');

const NOV = {
  per: '202611',
  sales: [
    { number: '0000000101', date: '05/11/2026', base: 1000, vat: 200 },
    { number: '0000000102', date: '06/11/2026', base: 500, vat: 100, name: 'Петров' },
    { number: '0000000090', date: '10/11/2026', base: -100, vat: -20, type: '03' },
  ],
  purch: [
    { number: '5001', date: '03/11/2026', base: 300, vat: 60 },
    { number: '5002', date: '28/10/2026', base: 50, vat: 10, type: '09' },
  ],
};

const zipOf = (entries) => {
  const z = new AdmZip();
  for (const [name, buf] of Object.entries(entries)) z.addFile(name, buf);
  return z.toBuffer();
};

describe('четене на месец', () => {
  it('декларация + дневници → прочетено и сверено', () => {
    const res = V.buildPeriod(napFiles(NOV));
    expect(res.period).toBe('202611');
    expect(res.vat_id).toBe(VAT);
    expect(res.decl['00-02']).toBe('Тест ЕООД');
    expect(res.decl['01-20']).toBeCloseTo(280, 2);
    expect(res.decl['01-41']).toBeCloseTo(70, 2);
    expect(res.decl['01-50']).toBeCloseTo(210, 2);
    expect(res.sales).toHaveLength(3);
    expect(res.sales[1]['02-08']).toBe('Петров');
    expect(res.sales[2]['02-10']).toBe(-100);
    expect(res.purch.map(r => r['03-06'])).toEqual(['5001', '5002']);
  });

  it('само декларацията — също става (дневниците идват после)', () => {
    const { DEKLAR } = napFiles(NOV);
    const res = V.buildPeriod({ DEKLAR });
    expect(res.period).toBe('202611');
    expect(res.sales).toBeUndefined();
  });

  it('броят документи в декларацията не съвпада с дневника → грешка', () => {
    const f = napFiles({ ...NOV, decl: { '00-05': 4 } });
    expect(() => V.buildPeriod(f)).toThrow(/4 документа/);
  });

  it('сборът на ДДС в дневника ≠ 01-20 → грешка', () => {
    const f = napFiles({ ...NOV, decl: { '01-20': 281, '01-50': 211, '01-71': 211 } });
    expect(() => V.buildPeriod(f)).toThrow(/01-20/);
  });

  it('дневник от друг месец → грешка', () => {
    const f = napFiles(NOV);
    const oct = napFiles({ ...NOV, per: '202610' });
    expect(() => V.buildPeriod({ DEKLAR: f.DEKLAR, PRODAGBI: oct.PRODAGBI })).toThrow(/202610/);
  });

  it('файлове на различни ДДС номера → грешка', () => {
    const f = napFiles(NOV);
    const other = napFiles({ ...NOV, vat: 'BG999999999' });
    expect(() => V.buildPeriod({ DEKLAR: f.DEKLAR, PRODAGBI: other.PRODAGBI })).toThrow(/различни ДДС номера/);
  });

  it('файл с изместени полета → грешка, не грешни числа', () => {
    const f = napFiles(NOV);
    const shifted = Buffer.concat([Buffer.from(' '), f.DEKLAR]);
    expect(() => V.parseDeklar(shifted)).toThrow(V.VatFileError);
  });
});

describe('разпознаване на файловете', () => {
  it('името — и с префикс, и с кирилско „ТХТ"', () => {
    expect(V.kindOf('2026-10_DEKLAR.TXT')).toBe('DEKLAR');
    expect(V.kindOf('nap/PRODAGBI.ТХТ')).toBe('PRODAGBI');
    expect(V.kindOf('pokupki.txt')).toBe('POKUPKI');
    expect(V.kindOf('бележка.pdf')).toBeNull();
  });

  it('няколко месеца наведнъж — ZIP и отделни файлове се групират по периода вътре', () => {
    const nov = napFiles(NOV);
    const oct = napFiles({ per: '202610', sales: [{ number: '0000000050', date: '02/10/2026', base: 100, vat: 20 }] });
    const files = [
      { name: 'oct.zip', buf: zipOf({ 'DEKLAR.TXT': oct.DEKLAR, 'PRODAGBI.TXT': oct.PRODAGBI, 'README.pdf': Buffer.from('x') }) },
      { name: 'DEKLAR.TXT', buf: nov.DEKLAR },
      { name: 'PRODAGBI.TXT', buf: nov.PRODAGBI },
    ];
    const { bundles, unknown, orphans } = V.readBundles(files);
    expect(Object.keys(bundles).sort()).toEqual(['202610', '202611']);
    expect(Object.keys(bundles['202610']).sort()).toEqual(['DEKLAR', 'PRODAGBI']);
    expect(unknown).toEqual(['README.pdf']);
    expect(orphans).toEqual([]);
    expect(V.buildPeriod(bundles['202610']).sales[0]['02-05']).toBe('0000000050');
  });

  it('празен дневник отива при единствения месец; при два месеца — в orphans', () => {
    const nov = napFiles({ per: '202611', sales: [{ number: '1', date: '01/11/2026', base: 10, vat: 2 }] });
    const one = V.readBundles([{ name: 'DEKLAR.TXT', buf: nov.DEKLAR }, { name: 'POKUPKI.TXT', buf: Buffer.alloc(0) }]);
    expect(Object.keys(one.bundles['202611']).sort()).toEqual(['DEKLAR', 'POKUPKI']);
    const oct = napFiles({ per: '202610' });
    const two = V.readBundles([
      { name: 'a/DEKLAR.TXT', buf: nov.DEKLAR }, { name: 'b/DEKLAR.TXT', buf: oct.DEKLAR },
      { name: 'POKUPKI.TXT', buf: Buffer.alloc(0) },
    ]);
    expect(two.orphans).toEqual(['POKUPKI.TXT']);
  });

  it('празен дневник при няколко месеца — по името на файла или по ZIP-а, в който е', () => {
    const nov = napFiles({ per: '202611', sales: [{ number: '1', date: '01/11/2026', base: 10, vat: 2 }] });
    const oct = napFiles({ per: '202610', sales: [{ number: '2', date: '01/10/2026', base: 10, vat: 2 }] });
    const empty = Buffer.alloc(0);
    const r = V.readBundles([
      { name: 'nap-oct.zip', buf: zipOf({ 'DEKLAR.TXT': oct.DEKLAR, 'POKUPKI.TXT': empty }) },
      { name: 'DEKLAR.TXT', buf: nov.DEKLAR },
      { name: '2026-11_POKUPKI.TXT', buf: empty },
    ]);
    expect(r.orphans).toEqual([]);
    expect(Object.keys(r.bundles['202610']).sort()).toEqual(['DEKLAR', 'POKUPKI']);
    expect(Object.keys(r.bundles['202611']).sort()).toEqual(['DEKLAR', 'POKUPKI']);
    expect(V.buildPeriod(r.bundles['202611']).purch).toEqual([]);
  });

  it('два файла от един вид за един месец → грешка', () => {
    const nov = napFiles(NOV);
    expect(() => V.readBundles([{ name: 'a/DEKLAR.TXT', buf: nov.DEKLAR }, { name: 'b/DEKLAR.TXT', buf: nov.DEKLAR }]))
      .toThrow(/два файла DEKLAR/);
  });
});
