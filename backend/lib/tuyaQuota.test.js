// Пестене на месечния лимит на Tuya.
//
// Повод (11.2026): безплатният пакет (~26 000 заявки/мес., общ за Skyrent и
// соларния контролер) свърши на 9-ти. Порталът на наемателя показваше „няма
// връзка" на всички уреди в ап. 4А, макар Tuya да ги виждаше онлайн. Skyrent
// взимаше нов токен за всяка заявка и всяка карта питаше поотделно на 30 сек.
const tuya = require('./tuyaClient');

const QUOTA = { success: false, code: 28841004, msg: 'IoT Core trial quota is exhausted' };
let calls;

function fakeTuya(handler) {
  calls = [];
  tuya._test.setFetch(async (url, opts = {}) => {
    const path = url.replace(/^https?:\/\/[^/]+/, '');
    calls.push({ method: opts.method || 'GET', path });
    const body = path.startsWith('/v1.0/token')
      ? { success: true, result: { access_token: 'tok', expire_time: 7200 } }
      : handler(path, opts);
    return { json: async () => body };
  });
}

const dp = (code, value) => ({ code, value });
const apiCalls = () => calls.filter(c => !c.path.startsWith('/v1.0/token'));
const tokenCalls = () => calls.filter(c => c.path.startsWith('/v1.0/token'));

beforeEach(() => {
  process.env.TUYA_ACCESS_ID = 'id';
  process.env.TUYA_ACCESS_SECRET = 'secret';
  tuya._test.reset();
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => { tuya._test.reset(); vi.restoreAllMocks(); });

describe('токенът', () => {
  it('се взима веднъж и се ползва, докато е валиден', async () => {
    fakeTuya(() => ({ success: true, result: [] }));
    await tuya.tuyaRequest('GET', '/v1.0/devices/a/status');
    await tuya.tuyaRequest('GET', '/v1.0/devices/b/status');
    await tuya.tuyaRequest('GET', '/v1.0/devices/c/status');
    expect(tokenCalls()).toHaveLength(1);
    expect(apiCalls()).toHaveLength(3);
  });

  it('обезсилен токен → нов токен и още един опит', async () => {
    let first = true;
    fakeTuya(() => { if (first) { first = false; return { success: false, code: 1010, msg: 'token invalid' }; } return { success: true, result: [] }; });
    const r = await tuya.tuyaRequest('GET', '/v1.0/devices/a/status');
    expect(r.success).toBe(true);
    expect(tokenCalls()).toHaveLength(2);
  });
});

describe('общо четене на състоянието', () => {
  it('апартамент с 3 уреда = 1 заявка, останалите идват от кеша', async () => {
    fakeTuya((path) => {
      expect(path).toBe('/v1.0/iot-03/devices/status?device_ids=a,b,c');
      return { success: true, result: [
        { id: 'a', status: [dp('switch', true), dp('cur_power', 120)] },
        { id: 'b', status: [dp('switch_1', false)] },
        { id: 'c', status: [dp('control', 'open')] },
      ] };
    });
    const peers = ['a', 'b', 'c'];
    const a = await tuya.deviceStatus('a', peers);
    const b = await tuya.deviceStatus('b', peers);
    const c = await tuya.deviceStatus('c', peers);
    expect(apiCalls()).toHaveLength(1);
    expect(a).toMatchObject({ online: true, on: true, power_w: 12 });
    expect(b).toMatchObject({ online: true, on: false });
    expect(c).toMatchObject({ online: true, on: true });
  });

  it('ако общото четене не е позволено — по един, и не опитва общото пак', async () => {
    fakeTuya((path) => path.includes('iot-03')
      ? { success: false, code: 1106, msg: 'permission deny' }
      : { success: true, result: [dp('switch', true)] });
    expect(await tuya.deviceStatus('a', ['a', 'b'])).toMatchObject({ online: true, on: true });
    expect(await tuya.deviceStatus('b', ['a', 'b'])).toMatchObject({ online: true, on: true });
    expect(apiCalls().filter(c => c.path.includes('iot-03'))).toHaveLength(1);
  });

  it('командата към уреда маха старото му състояние от кеша', async () => {
    let on = false;
    fakeTuya((path, opts) => {
      if (opts.method === 'POST') { on = JSON.parse(opts.body).commands[0].value; return { success: true, result: true }; }
      return { success: true, result: [dp('switch', on)] };
    });
    expect((await tuya.deviceStatus('a')).on).toBe(false);
    const r = await tuya.switchDevice('a', true);
    expect(r).toMatchObject({ ok: true, code: 'switch' });
    expect((await tuya.deviceStatus('a')).on).toBe(true);
  });
});

describe('изчерпан лимит', () => {
  it('състоянието казва, че е облакът, не уредът', async () => {
    fakeTuya(() => QUOTA);
    const st = await tuya.deviceStatus('a');
    expect(st).toMatchObject({ online: false, cloud: true, quota: true });
  });

  it('след отказ не звъни пак 30 минути', async () => {
    fakeTuya(() => QUOTA);
    await tuya.deviceStatus('a');
    const before = calls.length;
    await tuya.deviceStatus('b');
    await tuya.tuyaRequest('GET', '/v1.0/devices/c/status');
    expect(calls.length).toBe(before);
  });

  it('бутонът казва „лимит", а не „уредът няма ключ"', async () => {
    fakeTuya(() => QUOTA);
    const r = await tuya.switchDevice('a', false);
    expect(r.ok).toBe(false);
    expect(r.quota).toBe(true);
    expect(r.error).toMatch(/лимит/);
    expect(calls.some(c => c.method === 'POST')).toBe(false);
  });
});
