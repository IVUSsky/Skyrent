// Tuya Cloud клиент — изнесен от routes/smart.js, за да го ползва и порталът
// на наемателя (таб „Апартамент"), без да се дублира подписването.
//
// Подписване Tuya API v1.0 (HMAC-SHA256):
//   токен:   ACCESS_ID + t + nonce + stringToSign
//   заявка:  ACCESS_ID + access_token + t + nonce + stringToSign
//   stringToSign = METHOD \n sha256(body) \n\n path   (query подреден по азбучен ред)

const crypto = require('crypto');
const fetch = require('node-fetch');

const cfg = () => ({
  id: process.env.TUYA_ACCESS_ID,
  secret: process.env.TUYA_ACCESS_SECRET,
  base: process.env.TUYA_BASE_URL || 'https://openapi.tuyaeu.com',
});

function configured() { const c = cfg(); return !!(c.id && c.secret); }

function sortedPath(path) {
  const idx = path.indexOf('?');
  if (idx === -1) return path;
  return path.slice(0, idx) + '?' + path.slice(idx + 1).split('&').sort().join('&');
}

// ── Пестене на месечния лимит ─────────────────────────────────────────────
// Безплатният пакет на Tuya е ~26 000 заявки на месец и е ОБЩ за всички
// проекти в акаунта (Skyrent + соларният контролер в Лозен). През 11.2026
// свърши на 9-ти и до края на месеца нищо не се управляваше. Затова:
//  • токенът се пази, докато е валиден (беше: нов токен за ВСЯКА заявка = ×2);
//  • състоянията се четат наведнъж за много уреди и се пазят 60 сек;
//  • при изчерпан лимит спираме да звъним за 30 мин — отказът е сигурен.
const QUOTA_CODE = 28841004;
const QUOTA_PAUSE_MS = 30 * 60 * 1000;
const STATUS_TTL_MS = 60 * 1000;
const BATCH_MAX = 20;                         // толкова id приема /iot-03/devices/status
const TOKEN_ERRORS = new Set([1010, 1011]);   // невалиден / изтекъл токен

let fetchImpl = (...a) => fetch(...a);
let tokenCache = null;                        // { token, exp }
let quotaUntil = 0;
let batchBroken = false;                      // проектът не позволява общото четене → по един
const statusCache = new Map();                // tuyaId → { at, data }

const quotaResult = () => ({
  success: false, code: QUOTA_CODE,
  msg: 'Месечният безплатен лимит на Tuya е изчерпан — подновява се на 1-во число',
});

function isQuotaError(r) { return !!r && Number(r.code) === QUOTA_CODE; }

function noteQuota(r) {
  if (isQuotaError(r)) quotaUntil = Date.now() + QUOTA_PAUSE_MS;
  return r;
}

async function fetchToken() {
  const { id: ACCESS_ID, secret: ACCESS_SECRET, base: BASE_URL } = cfg();
  const t = Date.now().toString();
  const nonce = crypto.randomBytes(8).toString('hex');
  const tokenPath = '/v1.0/token?grant_type=1';
  const tokenStringToSign = ['GET', crypto.createHash('sha256').update('').digest('hex'), '', tokenPath].join('\n');
  const tokenSign = crypto.createHmac('sha256', ACCESS_SECRET)
    .update(ACCESS_ID + t + nonce + tokenStringToSign).digest('hex').toUpperCase();
  const tokenRes = await fetchImpl(`${BASE_URL}${tokenPath}`, {
    headers: { client_id: ACCESS_ID, sign: tokenSign, t, sign_method: 'HMAC-SHA256', nonce },
  });
  const tokenData = await tokenRes.json();
  if (isQuotaError(tokenData)) { noteQuota(tokenData); return quotaResult(); }
  if (!tokenData.success) throw new Error('Tuya token error: ' + (tokenData.msg || JSON.stringify(tokenData)));
  const ttl = Number(tokenData.result.expire_time) || 7200;
  tokenCache = { token: tokenData.result.access_token, exp: Date.now() + ttl * 1000 };
  return tokenCache;
}

async function getToken() {
  if (tokenCache && Date.now() < tokenCache.exp - 60 * 1000) return tokenCache;
  return fetchToken();
}

async function signedCall(token, method, path, body) {
  const { id: ACCESS_ID, secret: ACCESS_SECRET, base: BASE_URL } = cfg();
  const t2 = Date.now().toString();
  const nonce2 = crypto.randomBytes(8).toString('hex');
  const bodyStr = body ? JSON.stringify(body) : '';
  const bodyHash = crypto.createHash('sha256').update(bodyStr).digest('hex');
  const signPath = sortedPath(path);
  const stringToSign = [method, bodyHash, '', signPath].join('\n');
  const reqSign = crypto.createHmac('sha256', ACCESS_SECRET)
    .update(ACCESS_ID + token + t2 + nonce2 + stringToSign).digest('hex').toUpperCase();
  const res = await fetchImpl(`${BASE_URL}${signPath}`, {
    method,
    headers: {
      client_id: ACCESS_ID, access_token: token, sign: reqSign,
      t: t2, sign_method: 'HMAC-SHA256', nonce: nonce2, 'Content-Type': 'application/json',
    },
    body: body ? bodyStr : undefined,
  });
  return res.json();
}

async function tuyaRequest(method, path, body) {
  const { id: ACCESS_ID, secret: ACCESS_SECRET } = cfg();
  if (!ACCESS_ID || !ACCESS_SECRET) throw new Error('TUYA_ACCESS_ID/SECRET не са конфигурирани');
  if (Date.now() < quotaUntil) return quotaResult();

  let tok = await getToken();
  if (isQuotaError(tok)) return quotaResult();
  let result = await signedCall(tok.token, method, path, body);
  if (result && TOKEN_ERRORS.has(Number(result.code))) {
    // токенът е обезсилен преди срока (нов вход от друго място) — веднъж наново
    tokenCache = null;
    tok = await getToken();
    if (isQuotaError(tok)) return quotaResult();
    result = await signedCall(tok.token, method, path, body);
  }
  if (isQuotaError(result)) {
    console.log('[Tuya]', method, path, '-> лимитът е изчерпан, пауза 30 мин');
    noteQuota(result);
    return quotaResult();     // нашият текст, а не английският на Tuya — вижда го наемателят
  }
  // Команда към уред → старото му състояние вече не важи
  if (method !== 'GET') {
    const m = /\/devices\/([^/?]+)\//.exec(path);
    if (m) statusCache.delete(m[1]);
  }
  console.log('[Tuya]', method, path, '->', JSON.stringify(result));
  return result;
}

const fresh = (id) => {
  const hit = statusCache.get(id);
  return hit && Date.now() - hit.at < STATUS_TTL_MS ? hit : null;
};

// Суровото състояние ({success, result:[{code,value}]}) на един уред. `peers`
// са другите уреди, които страницата ще поиска след малко — четат се в същата
// заявка, така екран с 10 уреда струва 1 заявка, не 10.
async function statusList(tuyaId, peers = []) {
  const hit = fresh(tuyaId);
  if (hit) return hit.data;
  const ids = [tuyaId, ...new Set(peers)].filter((id, i, a) => id && a.indexOf(id) === i && (id === tuyaId || !fresh(id)))
    .slice(0, BATCH_MAX);
  if (ids.length > 1 && !batchBroken) {
    const r = await tuyaRequest('GET', `/v1.0/iot-03/devices/status?device_ids=${ids.join(',')}`);
    if (isQuotaError(r)) return r;
    if (r && r.success) {
      const at = Date.now();
      for (const d of (r.result || [])) {
        if (d && d.id) statusCache.set(d.id, { at, data: { success: true, result: d.status || [] } });
      }
      const mine = fresh(tuyaId);
      if (mine) return mine.data;
    } else {
      batchBroken = true;     // напр. липсва право за това API — минаваме на единично четене
    }
  }
  const r = await tuyaRequest('GET', `/v1.0/devices/${tuyaId}/status`);
  if (r && r.success) statusCache.set(tuyaId, { at: Date.now(), data: r });
  return r;
}

// Четене на състояние → подредени стойности. Никога не хвърля. Ако облакът
// откаже, връща { online:false, error, cloud:true } — уредът най-вероятно е
// наред, недостъпен е облакът (лимит, ключове, мрежа).
async function deviceStatus(tuyaDeviceId, peers = []) {
  if (!configured()) return { online: false, error: 'not_configured', cloud: true };
  try {
    const data = await statusList(tuyaDeviceId, peers);
    if (!data.success) return { online: false, error: data.msg || 'tuya_error', cloud: true, quota: isQuotaError(data) };
    const dps = {};
    for (const dp of (data.result || [])) dps[dp.code] = dp.value;
    return {
      online: true,
      // Моторът за щори няма ключ. `control` е последната ИЗПРАТЕНА команда
      // (open/stop/close), не измерено положение — но е единственото, по което
      // може да се каже накъде е тръгнала завесата. Без това `on` оставаше
      // null, бутонът „Затвори" стоеше сив и щорите можеха само да се отварят.
      on: dps['switch'] ?? dps['switch_1']
          ?? (dps['control'] != null ? dps['control'] === 'open' : null),
      curtain_percent: dps['percent_state'] ?? null,
      power_w: dps['cur_power'] != null ? dps['cur_power'] / 10 : null,
      voltage_v: dps['cur_voltage'] != null ? dps['cur_voltage'] / 10 : null,
      current_ma: dps['cur_current'] ?? null,
      energy_kwh: dps['add_ele'] != null ? dps['add_ele'] / 100 : null,
      temp_set: dps['temp_set'] ?? null,
      temp_current: dps['temp_current'] ?? null,
      mode: dps['mode'] ?? null,
    };
  } catch (e) {
    return { online: false, error: e.message, cloud: true };
  }
}

// Само за тестовете: подмяна на мрежата и чисто начало.
const _test = {
  setFetch(f) { fetchImpl = f; },
  reset() { tokenCache = null; quotaUntil = 0; batchBroken = false; statusCache.clear(); fetchImpl = (...a) => fetch(...a); },
};

// Кое DP управлява включването. Бушонът tongou ползва `switch`, клапанът
// NSB01 — `switch_1`, едноканални контакти понякога `switch_led`. Четенето
// на състоянието отдавна приема и двете (`on` по-горе), но командата пращаше
// само `switch` — затова клапанът на ап. 4А нямаше да реагира на нищо.
const SWITCH_CODES = ['switch', 'switch_1', 'switch_2', 'switch_led'];

// Изборът е отделно от мрежата, за да се тества без Tuya.
function pickSwitchCode(statusResult) {
  if (!statusResult || statusResult.success === false) return null;
  const list = Array.isArray(statusResult) ? statusResult : (statusResult.result || []);
  const codes = new Set(list.map(dp => dp && dp.code).filter(Boolean));
  return SWITCH_CODES.find(c => codes.has(c)) || null;
}

// Пита устройството кое DP има, вместо да гадае по вид. Кодовете не се
// менят, затова е достатъчно и състоянието от последната минута.
async function statusForCommand(tuyaDeviceId) {
  try { return await statusList(tuyaDeviceId); } catch { return null; }
}

async function switchCodeOf(tuyaDeviceId) {
  return pickSwitchCode(await statusForCommand(tuyaDeviceId));
}

// Облакът отказва (изчерпан лимит) → казваме това, а не „уредът няма ключ".
const cloudRefusal = (st) => (isQuotaError(st) ? { ok: false, error: st.msg, quota: true, result: st } : null);

// Моторите за щори нямат ключ: карат се с DP `control` (open/stop/close)
// или с `percent_control` (0–100). Пращането на `switch` към тях е същата
// грешка като с клапана — Tuya приема и не прави нищо.
const CURTAIN_CODES = ['control', 'percent_control', 'mach_operate'];

function pickCurtainCode(statusResult) {
  if (!statusResult || statusResult.success === false) return null;
  const list = Array.isArray(statusResult) ? statusResult : (statusResult.result || []);
  const codes = new Set(list.map(dp => dp && dp.code).filter(Boolean));
  return CURTAIN_CODES.find(c => codes.has(c)) || null;
}

// `open` вместо `on`: за завеса „включено" не значи нищо.
async function curtainCommand(tuyaDeviceId, open) {
  const st = await statusForCommand(tuyaDeviceId);
  const refused = cloudRefusal(st);
  if (refused) return refused;
  const code = pickCurtainCode(st);
  if (!code) return { ok: false, error: 'Устройството не приема команда за отваряне/затваряне', result: null };
  const value = code === 'percent_control' ? (open ? 100 : 0) : (open ? 'open' : 'close');
  const data = await tuyaRequest('POST', `/v1.0/devices/${tuyaDeviceId}/commands`, {
    commands: [{ code, value }],
  });
  return { ok: !!data.success, code, result: data };
}

async function switchDevice(tuyaDeviceId, on) {
  const st = await statusForCommand(tuyaDeviceId);
  const refused = cloudRefusal(st);
  if (refused) return refused;
  const code = pickSwitchCode(st);
  if (!code) {
    // Уред без ключ за включване — брава с пръстов отпечатък например.
    // По-добре ясен отказ, отколкото команда, която Tuya приема и игнорира.
    return { ok: false, error: 'Устройството няма ключ за включване/изключване', result: null };
  }
  const data = await tuyaRequest('POST', `/v1.0/devices/${tuyaDeviceId}/commands`, {
    commands: [{ code, value: !!on }],
  });
  return { ok: !!data.success, code, result: data };
}

module.exports = { tuyaRequest, statusList, deviceStatus, isQuotaError, QUOTA_CODE, _test, switchDevice, switchCodeOf, pickSwitchCode, curtainCommand, pickCurtainCode, CURTAIN_CODES, configured, sortedPath, SWITCH_CODES };
