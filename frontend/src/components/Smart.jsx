import { apiFetch } from '../api'
import React, { useState, useEffect, useCallback } from 'react'

const RISKY_TYPES = ['breaker', 'main', 'lock', 'gate']
const RISK_TEXT = {
  breaker: 'Спирането на тока сваля и рутера. След това уредът няма интернет и НЕ може да се включи от приложението — трябва физическо отиване до таблото.',
  main:    'Главен прекъсвач: спира тока на целия имот, включително хладилника и рутера.',
  lock:    'Брава: грешно заключване може да остави човек отвън.',
  gate:    'Портал: отваря достъп до общата част.',
}
const fmt = n => n != null ? Number(n).toLocaleString('bg-BG', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '—'
const fmt1 = n => n != null ? Number(n).toLocaleString('bg-BG', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) : '—'

// Имената на видовете — ползват се и при предложението от Smart Life
const TYPE_LABEL = {
  breaker: 'Бушон', ac: 'Климатик', ir_ac: 'Климатик (инфраред)', boiler: 'Бойлер',
  socket: 'Контакт', light: 'Осветление', curtain: 'Щори', water_valve: 'Спирателен кран',
  lock: 'Брава', router: 'Рутер',
}

function StatusCard({ label, value, unit, icon, color = 'gray' }) {
  const colors = {
    green:  'bg-green-50 border-green-200 text-green-700',
    red:    'bg-red-50 border-red-200 text-red-700',
    blue:   'bg-blue-50 border-blue-200 text-blue-700',
    yellow: 'bg-amber-50 border-amber-200 text-amber-700',
    gray:   'bg-gray-50 border-gray-200 text-gray-700',
  }
  return (
    <div className={`border rounded-xl p-4 ${colors[color]}`}>
      <div className="text-xs font-semibold uppercase tracking-wider opacity-70 mb-1">{icon} {label}</div>
      <div className="text-2xl font-bold">{value} <span className="text-sm font-normal">{unit}</span></div>
    </div>
  )
}

// Климатиците без Wi-Fi се карат през инфраред контролер. В контролера може да
// има научени няколко „дистанционни" (климатик, телевизор…), затова тук се избира
// кое точно отговаря на този климатик, и веднага може да се пробва.
function IrRemotePicker({ device, API }) {
  const [remotes, setRemotes] = useState(null)
  const [chosen, setChosen] = useState(device.ir_remote_id || '')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState(null)
  const [temp, setTemp] = useState(24)

  const auth = () => ({ Authorization: 'Bearer ' + localStorage.getItem('skyrent_token'), 'Content-Type': 'application/json' })

  const load = async () => {
    setBusy(true); setMsg(null)
    try {
      const r = await fetch(`${API}/api/smart/devices/${device.id}/ir-remotes`, { headers: auth() })
      const j = await r.json()
      if (!r.ok) throw new Error(j.error || 'не отговори')
      setRemotes(j.remotes || [])
      if (!j.remotes?.length) setMsg('Контролерът още няма научени дистанционни — добави климатика в Smart Life.')
    } catch (e) { setMsg('Грешка: ' + e.message) } finally { setBusy(false) }
  }

  const save = async (remote_id) => {
    setBusy(true); setMsg(null)
    try {
      const r = await fetch(`${API}/api/smart/devices/${device.id}`, {
        method: 'PATCH', headers: auth(), body: JSON.stringify({ ir_remote_id: remote_id }),
      })
      if (!r.ok) throw new Error((await r.json()).error || 'не се запази')
      setChosen(remote_id); setMsg('Запазено.')
    } catch (e) { setMsg('Грешка: ' + e.message) } finally { setBusy(false) }
  }

  const probe = async (body, label) => {
    setBusy(true); setMsg(null)
    try {
      const r = await fetch(`${API}/api/smart/devices/${device.id}/ir-command`, {
        method: 'POST', headers: auth(), body: JSON.stringify(body),
      })
      const j = await r.json()
      if (!r.ok) throw new Error(j.error || 'климатикът не отговори')
      setMsg(label + ' — изпратено.')
    } catch (e) { setMsg('Грешка: ' + e.message) } finally { setBusy(false) }
  }

  return (
    <div className="mb-4 p-3 bg-amber-50 border border-amber-200 rounded-lg text-xs">
      <div className="font-semibold text-amber-900 mb-2">📡 Инфраред управление</div>
      {chosen ? (
        <div className="text-amber-800 mb-2">Избрано дистанционно: <code className="bg-white px-1 rounded">{chosen}</code></div>
      ) : (
        <div className="text-amber-800 mb-2">Още няма избрано дистанционно — без него климатикът не се управлява.</div>
      )}

      <div className="flex flex-wrap gap-2 items-center">
        <button onClick={load} disabled={busy}
          className="px-2 py-1 bg-amber-200 hover:bg-amber-300 rounded disabled:opacity-50">
          {busy ? 'Чака…' : 'Намери дистанционните'}
        </button>
        {chosen && (
          <>
            <button onClick={() => probe({ on: true, temp }, 'Включване на ' + temp + '°')} disabled={busy}
              className="px-2 py-1 bg-white border border-amber-300 rounded hover:bg-amber-100">Пробвай вкл.</button>
            <button onClick={() => probe({ on: false }, 'Изключване')} disabled={busy}
              className="px-2 py-1 bg-white border border-amber-300 rounded hover:bg-amber-100">Пробвай изкл.</button>
            <label className="flex items-center gap-1">
              <input type="number" min="16" max="30" value={temp}
                onChange={e => setTemp(Number(e.target.value))}
                className="w-14 border border-amber-300 rounded px-1 py-0.5" />°C
            </label>
          </>
        )}
      </div>

      {remotes && remotes.length > 0 && (
        <div className="mt-2 space-y-1">
          {remotes.map(r => (
            <button key={r.remote_id} onClick={() => save(r.remote_id)} disabled={busy}
              className={`block w-full text-left px-2 py-1 rounded border ${
                chosen === r.remote_id ? 'bg-amber-200 border-amber-400' : 'bg-white border-amber-200 hover:bg-amber-100'}`}>
              {r.name}{r.brand ? ' · ' + r.brand : ''} <span className="text-amber-700">({r.remote_id})</span>
            </button>
          ))}
        </div>
      )}
      {msg && <div className="mt-2 text-amber-900">{msg}</div>}
      <div className="mt-2 text-amber-700">
        Инфраредът е еднопосочен: ако климатикът бъде изключен с истинското дистанционно,
        тук ще продължи да пише, че работи.
      </div>
    </div>
  )
}

function DeviceCard({ device, API, properties, onDelete, onTypeChange, onTenantControl, onTenantRisky }) {
  const [status, setStatus]     = useState(null)
  const [loading, setLoading]   = useState(false)
  const [toggling, setToggling] = useState(false)
  const [confirmOff, setConfirmOff] = useState(false)
  const [reporting, setReporting]   = useState(false)
  const [reportMonth, setReportMonth] = useState(new Date().toISOString().slice(0, 7))
  const [reportMsg, setReportMsg]     = useState(null)

  const loadStatus = useCallback(() => {
    setLoading(true)
    apiFetch(`${API}/api/smart/devices/${device.id}/status`)
      .then(r => r.json())
      .then(d => { setStatus(d); setLoading(false) })
      .catch(() => setLoading(false))
  }, [API, device.id])

  // На 5 мин и само докато страницата се вижда: всяко четене е заявка към
  // Tuya, а безплатният месечен лимит е общ за всички уреди и за соларния контролер.
  useEffect(() => {
    loadStatus()
    const interval = setInterval(() => { if (!document.hidden) loadStatus() }, 5 * 60 * 1000)
    const onVisible = () => { if (!document.hidden) loadStatus() }
    document.addEventListener('visibilitychange', onVisible)
    return () => { clearInterval(interval); document.removeEventListener('visibilitychange', onVisible) }
  }, [loadStatus])

  const isCurtain = String(device.type || '').toLowerCase() === 'curtain'

  const toggle = async (on) => {
    setToggling(true)
    setConfirmOff(false)
    await apiFetch(`${API}/api/smart/devices/${device.id}/control`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ on }),
    })
    setTimeout(loadStatus, 1500)
    setToggling(false)
  }

  const sendReport = async () => {
    setReporting(true)
    setReportMsg(null)
    const r = await apiFetch(`${API}/api/smart/devices/${device.id}/report`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ month: reportMonth }),
    }).then(r => r.json())
    setReporting(false)
    setReportMsg(r.ok ? `✓ Изпратен на ${r.sent_to} — ${r.monthly_kwh?.toFixed(2)} kWh` : `✗ ${r.error}`)
    setTimeout(() => setReportMsg(null), 6000)
  }

  const prop = properties.find(p => p.id === device.property_id)
  const isOn = status?.switch

  return (
    <div className="bg-white border border-gray-200 rounded-2xl shadow-sm p-5">
      <div className="flex items-start justify-between mb-4">
        <div>
          <div className="font-bold text-gray-900 text-lg">{device.name}</div>
          <div className="text-sm text-gray-500">{prop?.адрес || '— без имот —'}</div>
        </div>
        <div className="flex items-center gap-2">
          <span className={`text-xs px-2 py-1 rounded-full font-medium ${
            loading ? 'bg-gray-100 text-gray-500' :
            isOn    ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'
          }`}>
            {loading ? 'Зарежда...' : isOn ? '⚡ Включен' : '○ Изключен'}
          </span>
          <select defaultValue={device.type} onChange={e => onTypeChange(device.id, e.target.value)}
            className="text-xs border border-gray-200 rounded px-1 py-0.5 text-gray-500">
            <option value="breaker">Бушон</option>
            <option value="ac">Климатик (Wi-Fi)</option>
            <option value="ir_ac">Климатик (инфраред)</option>
            <option value="boiler">Бойлер</option>
            <option value="socket">Контакт</option>
            <option value="light">Осветление</option>
            <option value="water_valve">Спирателен кран</option>
            <option value="lock">Брава</option>
            <option value="router">Рутер</option>
          </select>
          <button onClick={() => onDelete(device.id)}
            className="text-gray-300 hover:text-red-400 text-lg transition-colors">×</button>
        </div>
      </div>

      {/* Достъп за наемателя. Опасните видове искат втора, изрична отметка —
          виж lib/tenantDeviceAccess.js и инцидента с бушона на ап.9. */}
      {device.type !== 'router' && (<>
        <label className="flex items-start gap-2 mb-2 cursor-pointer text-xs">
          <input type="checkbox" className="mt-0.5" defaultChecked={!!device.tenant_control}
            onChange={e => onTenantControl && onTenantControl(device.id, e.target.checked)} />
          <span>
            <span className="font-medium text-gray-700">Наемателят може да го управлява</span>
            <span className="block text-gray-400">Показва се в портала → таб „Апартамент". Без отметка само вижда консумацията.</span>
          </span>
        </label>
        {RISKY_TYPES.includes(device.type) && device.tenant_control ? (
          <label className="flex items-start gap-2 mb-3 cursor-pointer text-xs bg-red-50 border border-red-200 rounded-lg p-2">
            <input type="checkbox" className="mt-0.5" defaultChecked={!!device.tenant_control_risky}
              onChange={e => {
                if (e.target.checked && !confirm(RISK_TEXT[device.type] + '\n\nНаистина ли да се даде на наемателя?')) {
                  e.target.checked = false; return
                }
                onTenantRisky && onTenantRisky(device.id, e.target.checked)
              }} />
            <span>
              <span className="font-medium text-red-700">Да, и този опасен уред</span>
              <span className="block text-red-600">{RISK_TEXT[device.type]}</span>
            </span>
          </label>
        ) : null}
      </>)}

      {/* Климатик без Wi-Fi: избор на „дистанционно" в инфраред контролера */}
      {device.type === 'ir_ac' && <IrRemotePicker device={device} API={API} />}

      {/* Облакът отказва (напр. изчерпан месечен лимит на Tuya) — казваме защо, вместо празни „—" */}
      {status?.error && !loading && (
        <div className="bg-amber-50 border border-amber-200 text-amber-800 rounded-lg p-2 text-xs mb-3">⚠️ {status.error}</div>
      )}

      {/* Live metrics */}
      {status && !loading && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-5">
          <StatusCard label="Мощност"    value={fmt1(status.power_w)}   unit="W"   icon="⚡" color={status.power_w > 0 ? 'blue' : 'gray'} />
          <StatusCard label="Напрежение" value={fmt1(status.voltage_v)} unit="V"   icon="〰" color="gray" />
          <StatusCard label="Ток"        value={status.current_ma != null ? fmt1(status.current_ma / 1000) : '—'} unit="A" icon="↯" color="gray" />
          <StatusCard label="Консумация" value={fmt(status.energy_kwh)} unit="kWh" icon="📊" color="yellow" />
        </div>
      )}

      {/* Controls */}
      <div className="flex gap-3">
        {isCurtain ? (
          <>
            <button onClick={() => toggle(true)} disabled={toggling || isOn}
              className={`flex-1 py-2.5 rounded-xl font-semibold text-sm ${isOn ? 'bg-gray-100 text-gray-400 cursor-not-allowed' : 'bg-blue-600 hover:bg-blue-700 text-white'}`}>
              🪟 Отвори
            </button>
            <button onClick={() => toggle(false)} disabled={toggling || isOn === false}
              className={`flex-1 py-2.5 rounded-xl font-semibold text-sm ${isOn === false ? 'bg-gray-100 text-gray-400 cursor-not-allowed' : 'bg-slate-200 hover:bg-slate-300 text-slate-700'}`}>
              🪟 Затвори
            </button>
          </>
        ) : confirmOff ? (
          <>
            <span className="text-sm text-red-600 flex-1 self-center">Сигурен ли си?</span>
            <button onClick={() => setConfirmOff(false)}
              className="px-4 py-2 text-sm bg-gray-100 hover:bg-gray-200 rounded-lg">Не</button>
            <button onClick={() => toggle(false)} disabled={toggling}
              className="px-4 py-2 text-sm font-bold bg-red-600 hover:bg-red-700 text-white rounded-lg">
              Изключи
            </button>
          </>
        ) : (
          <>
            <button onClick={() => toggle(true)} disabled={toggling || isOn}
              className={`flex-1 py-2.5 rounded-xl font-semibold text-sm transition-colors ${
                isOn ? 'bg-gray-100 text-gray-400 cursor-not-allowed' : 'bg-green-600 hover:bg-green-700 text-white'
              }`}>
              ⚡ Включи
            </button>
            <button onClick={() => setConfirmOff(true)} disabled={toggling || !isOn}
              className={`flex-1 py-2.5 rounded-xl font-semibold text-sm transition-colors ${
                !isOn ? 'bg-gray-100 text-gray-400 cursor-not-allowed' : 'bg-red-100 hover:bg-red-200 text-red-700'
              }`}>
              ○ Изключи
            </button>
            <button onClick={loadStatus} title="Опресни"
              className="px-3 py-2.5 bg-gray-100 hover:bg-gray-200 rounded-xl text-gray-600 text-sm">
              ↻
            </button>
          </>
        )}
      </div>
      {/* Monthly report */}
      <div className="mt-4 pt-4 border-t border-gray-100">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-xs font-semibold text-gray-500 uppercase">📧 Месечен отчет</span>
          <input type="month" value={reportMonth} onChange={e => setReportMonth(e.target.value)}
            className="border border-gray-300 rounded-lg px-2 py-1 text-sm focus:outline-none focus:ring-1 focus:ring-blue-400" />
          <button onClick={sendReport} disabled={reporting}
            className="px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold rounded-lg disabled:opacity-50">
            {reporting ? 'Изпраща...' : 'Изпрати'}
          </button>
        </div>
        {reportMsg && (
          <div className={`mt-2 text-xs px-3 py-1.5 rounded-lg ${reportMsg.startsWith('✓') ? 'bg-green-50 text-green-700' : 'bg-red-50 text-red-700'}`}>
            {reportMsg}
          </div>
        )}
      </div>
    </div>
  )
}

function AddDeviceModal({ API, properties, onClose, onSaved }) {
  const [form, setForm] = useState({ tuya_device_id: '', name: '', property_id: '', type: 'breaker' })
  const [saving, setSaving] = useState(false)
  const [found, setFound] = useState(null)      // какво е намерено в Tuya акаунта
  const [finding, setFinding] = useState(false)
  const [findErr, setFindErr] = useState(null)

  // Чете устройствата направо от Smart Life, вместо номерът да се преписва на ръка
  const discover = async () => {
    setFinding(true); setFindErr(null)
    try {
      const r = await apiFetch(`${API}/api/smart/discover`).then(x => x.json())
      if (!r.ok) throw new Error(r.error || 'Tuya не отговори')
      setFound(r.devices || [])
      if (!r.devices?.length) setFindErr('В акаунта няма устройства — добави ги първо в Smart Life.')
    } catch (e) { setFindErr('Грешка: ' + e.message) } finally { setFinding(false) }
  }

  const pick = (d) => setForm(f => ({
    ...f,
    tuya_device_id: d.tuya_device_id,
    name: d.name || f.name,
    type: d.suggested_type || f.type,
  }))

  const save = async () => {
    if (!form.tuya_device_id) return
    setSaving(true)
    await apiFetch(`${API}/api/smart/devices`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...form, property_id: form.property_id || null }),
    })
    setSaving(false)
    onSaved()
    onClose()
  }

  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md p-6">
        <h3 className="font-bold text-gray-900 text-lg mb-4">Добави смарт устройство</h3>

        {/* Номерът се взема от Smart Life, вместо да се преписва на ръка */}
        <div className="mb-4 p-3 bg-blue-50 border border-blue-200 rounded-lg">
          <button onClick={discover} disabled={finding}
            className="px-3 py-1.5 text-sm bg-blue-600 hover:bg-blue-700 text-white rounded-lg disabled:opacity-50">
            {finding ? 'Търси…' : '🔍 Намери устройствата в Smart Life'}
          </button>
          {findErr && <div className="text-xs text-red-600 mt-2">{findErr}</div>}
          {found && found.length > 0 && (
            <div className="mt-2 max-h-56 overflow-auto space-y-1">
              {found.map(d => (
                <button key={d.tuya_device_id} onClick={() => pick(d)} disabled={d.already_added}
                  className={`block w-full text-left px-2 py-1.5 rounded border text-xs ${
                    d.already_added ? 'bg-gray-100 border-gray-200 text-gray-400 cursor-not-allowed'
                    : form.tuya_device_id === d.tuya_device_id ? 'bg-blue-200 border-blue-400'
                    : 'bg-white border-blue-200 hover:bg-blue-100'}`}>
                  <span className="font-medium">{d.name}</span>
                  {d.online === false && <span className="text-amber-600"> · офлайн</span>}
                  {d.already_added && <span> · вече е добавено</span>}
                  {!d.already_added && d.suggested_type && <span className="text-blue-700"> · {TYPE_LABEL[d.suggested_type] || d.suggested_type}</span>}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="space-y-3">
          <div>
            <label className="block text-xs font-semibold text-gray-500 uppercase mb-1">Tuya Device ID</label>
            <input value={form.tuya_device_id} onChange={e => setForm(f => ({...f, tuya_device_id: e.target.value}))}
              placeholder="bf020e1acc3912ebf2gcp7"
              className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400" />
          </div>
          <div>
            <label className="block text-xs font-semibold text-gray-500 uppercase mb-1">Име</label>
            <input value={form.name} onChange={e => setForm(f => ({...f, name: e.target.value}))}
              placeholder="Бушон Ап. 4а"
              className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400" />
          </div>
          <div>
            <label className="block text-xs font-semibold text-gray-500 uppercase mb-1">Имот</label>
            <select value={form.property_id} onChange={e => setForm(f => ({...f, property_id: e.target.value}))}
              className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400">
              <option value="">— без имот —</option>
              {properties.map(p => <option key={p.id} value={p.id}>{p.адрес}</option>)}
            </select>
          </div>
          <div>
            <label className="block text-xs font-semibold text-gray-500 uppercase mb-1">Тип</label>
            <select value={form.type} onChange={e => setForm(f => ({...f, type: e.target.value}))}
              className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400">
              <option value="breaker">Предпазител / Бушон</option>
              <option value="ac">Климатик (със Wi-Fi)</option>
              <option value="ir_ac">Климатик (без Wi-Fi, през инфраред)</option>
              <option value="boiler">Бойлер</option>
              <option value="socket">Контакт</option>
              <option value="light">Осветление</option>
              <option value="water_valve">Спирателен кран</option>
              <option value="lock">Смарт брава</option>
              <option value="router">Рутер / Интернет</option>
            </select>
            {['ac', 'boiler', 'socket', 'light', 'water_valve'].includes(form.type) && (
              <div className="text-xs text-gray-500 mt-1">
                Този вид може да се даде на наемателя — отметката „Наемателят може да управлява“
                се вдига след добавянето.
              </div>
            )}
            {['breaker', 'lock', 'router'].includes(form.type) && (
              <div className="text-xs text-gray-500 mt-1">
                Този вид никога не се дава на наемателя — едно натискане би спряло
                хладилника и рутера.
              </div>
            )}
          </div>
        </div>
        <div className="flex gap-3 justify-end mt-5">
          <button onClick={onClose} className="px-4 py-2 text-sm bg-gray-100 hover:bg-gray-200 rounded-lg">Отказ</button>
          <button onClick={save} disabled={saving || !form.tuya_device_id}
            className="px-5 py-2 text-sm font-bold bg-blue-600 hover:bg-blue-700 text-white rounded-lg disabled:opacity-50">
            {saving ? 'Запазва...' : 'Добави'}
          </button>
        </div>
      </div>
    </div>
  )
}

const UNLOCK_LABELS = {
  unlock_fingerprint: '👆 Пръстов отпечатък',
  unlock_password:    '🔢 Парола',
  unlock_card:        '💳 Карта',
  unlock_app:         '📱 Приложение',
  unlock_temporary:   '⏱ Временна парола',
  unlock_temp_pwd:    '⏱ Временна парола',
  unlock_key:         '🔑 Ключ',
  unlock_face:        '😊 Лице',
  alarm_lock:         '🚨 Аларма',
  open_inside:        '🚪 Отворена отвътре',
  close_inside:       '🚪 Затворена отвътре',
}

function LockCard({ device, API, properties, onDelete }) {
  const [tab, setTab]           = useState('records')
  const [records, setRecords]   = useState([])
  const [members, setMembers]   = useState([])
  const [lockStatus, setLockStatus] = useState(null)
  const [loadingRec, setLoadingRec] = useState(false)
  const [loadingMem, setLoadingMem] = useState(false)
  const [confirmAction, setConfirmAction] = useState(null) // 'unlock' | 'lock'
  const [controlling, setControlling]     = useState(false)
  const [controlMsg, setControlMsg]       = useState(null)
  const [tempForm, setTempForm] = useState({ name: '', hours: 24 })
  const [tempResult, setTempResult] = useState(null)
  const [generating, setGenerating] = useState(false)
  const [confirmDel, setConfirmDel] = useState(false)

  const prop = properties.find(p => p.id === device.property_id)

  const loadStatus = useCallback(() => {
    apiFetch(`${API}/api/smart/devices/${device.id}/lock/status`)
      .then(r => r.json()).then(setLockStatus).catch(() => {})
  }, [API, device.id])

  const [recordsUnsupported, setRecordsUnsupported] = useState(false)

  const loadRecords = useCallback(() => {
    setLoadingRec(true)
    apiFetch(`${API}/api/smart/devices/${device.id}/lock/records`)
      .then(r => r.json()).then(d => {
        setRecords(d.records || [])
        setRecordsUnsupported(!!d.unsupported)
        setLoadingRec(false)
      })
      .catch(() => setLoadingRec(false))
  }, [API, device.id])

  const loadMembers = useCallback(() => {
    setLoadingMem(true)
    apiFetch(`${API}/api/smart/devices/${device.id}/lock/members`)
      .then(r => r.json()).then(d => { setMembers(d.members || []); setLoadingMem(false) })
      .catch(() => setLoadingMem(false))
  }, [API, device.id])

  useEffect(() => { loadRecords(); loadStatus() }, [loadRecords, loadStatus])
  useEffect(() => { if (tab === 'members') loadMembers() }, [tab, loadMembers])

  const control = async (unlock) => {
    setControlling(true); setConfirmAction(null); setControlMsg(null)
    const r = await apiFetch(`${API}/api/smart/devices/${device.id}/lock/control`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ unlock }),
    }).then(r => r.json()).catch(e => ({ ok: false, error: e.message }))
    setControlling(false)
    if (!r.ok) setControlMsg(`✗ ${r.error || r.result?.msg || 'Грешка'}`)
    else setControlMsg(unlock ? '✓ Командата за отключване е изпратена' : '✓ Командата за заключване е изпратена')
    setTimeout(() => { setControlMsg(null); loadStatus(); loadRecords() }, 3000)
  }

  const generateTemp = async () => {
    setGenerating(true); setTempResult(null)
    const now = Math.floor(Date.now() / 1000)
    const r = await apiFetch(`${API}/api/smart/devices/${device.id}/lock/temp-password`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: tempForm.name || 'Временен код',
        effective_time: now,
        invalid_time: now + parseInt(tempForm.hours) * 3600,
      }),
    }).then(r => r.json())
    setGenerating(false)
    setTempResult(r)
  }

  const fmtTime = ts => {
    if (!ts) return '—'
    const d = new Date(typeof ts === 'number' && ts < 9999999999 ? ts * 1000 : ts)
    return d.toLocaleString('bg-BG')
  }

  return (
    <div className="bg-white border border-gray-200 rounded-2xl shadow-sm p-5">
      {/* Header */}
      <div className="flex items-start justify-between mb-4">
        <div>
          <div className="font-bold text-gray-900 text-lg">🔐 {device.name}</div>
          <div className="text-sm text-gray-500">{prop?.адрес || '— без имот —'}</div>
        </div>
        <div className="flex items-center gap-2">
          {confirmDel ? (
            <>
              <button onClick={() => setConfirmDel(false)} className="text-xs px-2 py-1 bg-gray-100 rounded">Не</button>
              <button onClick={() => onDelete(device.id)} className="text-xs px-2 py-1 bg-red-600 text-white rounded">Премахни</button>
            </>
          ) : (
            <button onClick={() => setConfirmDel(true)} className="text-gray-300 hover:text-red-400 text-lg">×</button>
          )}
        </div>
      </div>

      {/* Status + controls */}
      <div className="mb-4 space-y-2">
        <div className="flex items-center gap-2 mb-1 flex-wrap">
          <span className={`text-xs px-2 py-1 rounded-full font-medium ${
            lockStatus == null ? 'bg-gray-100 text-gray-500' :
            lockStatus.locked ? 'bg-red-100 text-red-700' : 'bg-green-100 text-green-700'
          }`}>
            {lockStatus == null ? '⏳ Зарежда...' : lockStatus.locked ? '🔒 Заключена' : '🔓 Отключена'}
          </span>
          {lockStatus?.battery != null && (
            <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${
              lockStatus.battery > 30 ? 'bg-green-50 text-green-600' : 'bg-amber-50 text-amber-600'
            }`}>
              🔋 {lockStatus.battery}%
            </span>
          )}
          <button onClick={loadStatus} className="text-xs text-gray-400 hover:text-gray-600">↻</button>
        </div>

        {confirmAction ? (
          <div className="flex items-center gap-3">
            <span className="text-sm text-amber-700 flex-1">
              {confirmAction === 'unlock' ? 'Отключи бравата?' : 'Заключи бравата?'}
            </span>
            <button onClick={() => setConfirmAction(null)} className="px-3 py-1.5 text-sm bg-gray-100 rounded-lg">Не</button>
            <button onClick={() => control(confirmAction === 'unlock')} disabled={controlling}
              className={`px-4 py-1.5 text-sm font-bold text-white rounded-lg ${confirmAction === 'unlock' ? 'bg-green-600' : 'bg-red-600'}`}>
              {controlling ? '...' : confirmAction === 'unlock' ? 'Отключи' : 'Заключи'}
            </button>
          </div>
        ) : (
          <div className="flex gap-2">
            <button onClick={() => setConfirmAction('unlock')} disabled={controlling}
              className="flex-1 py-2 bg-green-600 hover:bg-green-700 text-white font-semibold rounded-xl text-sm">
              🔓 Отключи
            </button>
            <button onClick={() => setConfirmAction('lock')} disabled={controlling}
              className="flex-1 py-2 bg-red-600 hover:bg-red-700 text-white font-semibold rounded-xl text-sm">
              🔒 Заключи
            </button>
          </div>
        )}
      </div>

      {controlMsg && (
        <div className={`text-xs px-3 py-1.5 rounded-lg mb-2 ${controlMsg.startsWith('✓') ? 'bg-green-50 text-green-700' : 'bg-red-50 text-red-700'}`}>
          {controlMsg}
        </div>
      )}

      {/* Tabs */}
      <div className="flex gap-1 bg-gray-100 rounded-lg p-1 mb-4">
        {[['records','📋 История'],['temp','⏱ Временна парола'],['members','👥 Членове']].map(([id,lbl]) => (
          <button key={id} onClick={() => setTab(id)}
            className={`flex-1 py-1.5 rounded-md text-xs font-medium transition-colors ${tab===id ? 'bg-white text-blue-700 shadow-sm' : 'text-gray-600'}`}>
            {lbl}
          </button>
        ))}
      </div>

      {/* Records tab */}
      {tab === 'records' && (
        <div>
          <div className="flex justify-between items-center mb-2">
            <span className="text-xs font-semibold text-gray-500 uppercase">Последни 30 дни</span>
            <button onClick={loadRecords} className="text-xs text-blue-600 hover:underline">↻ Обнови</button>
          </div>
          {loadingRec ? <div className="text-sm text-gray-400 py-4 text-center">Зарежда...</div> :
          recordsUnsupported ? <div className="text-sm text-gray-400 py-4 text-center">История не се поддържа за този модел брава</div> :
          records.length === 0 ? <div className="text-sm text-gray-400 py-4 text-center">Няма записи</div> :
          <div className="space-y-1 max-h-64 overflow-y-auto">
            {records.map((r, i) => (
              <div key={i} className="flex items-center justify-between py-2 border-b border-gray-50 text-sm">
                <span className="text-gray-700">{UNLOCK_LABELS[r.code] || r.code}</span>
                <span className="text-xs text-gray-400">{fmtTime(r.event_time)}</span>
              </div>
            ))}
          </div>}
        </div>
      )}

      {/* Temp password tab */}
      {tab === 'temp' && (
        <div className="space-y-3">
          <div>
            <label className="block text-xs font-semibold text-gray-500 uppercase mb-1">Наименование</label>
            <input value={tempForm.name} onChange={e => setTempForm(f => ({...f, name: e.target.value}))}
              placeholder="Наемател / Техник / Гост"
              className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-blue-400" />
          </div>
          <div>
            <label className="block text-xs font-semibold text-gray-500 uppercase mb-1">Валидност (часове)</label>
            <select value={tempForm.hours} onChange={e => setTempForm(f => ({...f, hours: e.target.value}))}
              className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-blue-400">
              <option value="1">1 час</option>
              <option value="4">4 часа</option>
              <option value="8">8 часа</option>
              <option value="24">24 часа</option>
              <option value="72">3 дни</option>
              <option value="168">7 дни</option>
            </select>
          </div>
          <button onClick={generateTemp} disabled={generating}
            className="w-full py-2.5 bg-blue-600 hover:bg-blue-700 text-white font-semibold rounded-xl text-sm disabled:opacity-50">
            {generating ? 'Генерира...' : '🔑 Генерирай временна парола'}
          </button>
          {tempResult && (
            <div className={`p-3 rounded-lg text-sm ${tempResult.ok ? 'bg-green-50 text-green-800' : 'bg-red-50 text-red-700'}`}>
              {tempResult.ok
                ? <><strong>Код:</strong> {tempResult.result?.password || JSON.stringify(tempResult.result)}</>
                : `Грешка: ${tempResult.error}`}
            </div>
          )}
        </div>
      )}

      {/* Members tab */}
      {tab === 'members' && (
        <div>
          <div className="flex justify-between items-center mb-2">
            <span className="text-xs font-semibold text-gray-500 uppercase">Потребители</span>
            <button onClick={loadMembers} className="text-xs text-blue-600 hover:underline">↻ Обнови</button>
          </div>
          {loadingMem ? <div className="text-sm text-gray-400 py-4 text-center">Зарежда...</div> :
          members.length === 0 ? <div className="text-sm text-gray-400 py-4 text-center">Няма регистрирани членове</div> :
          <div className="space-y-1 max-h-64 overflow-y-auto">
            {members.map((m, i) => (
              <div key={i} className="flex items-center justify-between py-2 border-b border-gray-50 text-sm">
                <div>
                  <div className="font-medium text-gray-800">{m.name || m.user_name || `Потребител ${i+1}`}</div>
                  <div className="text-xs text-gray-400">{m.type || m.unlock_type || ''}</div>
                </div>
                <span className={`text-xs px-2 py-0.5 rounded-full ${m.status === 1 || m.enable ? 'bg-green-100 text-green-700' : 'bg-gray-100 text-gray-500'}`}>
                  {m.status === 1 || m.enable ? 'Активен' : 'Неактивен'}
                </span>
              </div>
            ))}
          </div>}
        </div>
      )}
    </div>
  )
}

// ── Споделяне със Smart Life ─────────────────────────────────────────────
// Наемателите управляват уредите от своето Smart Life — безплатният план на
// Tuya дава само 5 управляеми уреда за управление през Skyrent. Тук стои
// списъкът какво да споделиш и какво да махнеш след изнасяне.
function SharingPanel({ API, reloadKey }) {
  const [data, setData] = useState(null)
  const [accounts, setAccounts] = useState({})
  const [msg, setMsg] = useState('')

  const load = useCallback(() => {
    apiFetch(`${API}/api/smart/sharing`).then(r => r.json()).then(setData).catch(() => {})
  }, [API])
  useEffect(() => { load() }, [load, reloadKey])

  const mark = async (contractId, action) => {
    setMsg('')
    const r = await apiFetch(`${API}/api/smart/sharing/${contractId}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action }),
    })
    if (!r.ok) setMsg((await r.json().catch(() => ({}))).error || 'Не се получи')
    load()
  }

  const saveAccount = async (contractId) => {
    setMsg('')
    const r = await apiFetch(`${API}/api/smart/sharing/${contractId}/account`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ account: accounts[contractId] || '' }),
    })
    if (!r.ok) setMsg((await r.json().catch(() => ({}))).error || 'Не се получи')
    load()
  }

  const setMode = async (mode) => {
    await apiFetch(`${API}/api/smart/sharing/mode`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode }),
    })
    load()
  }

  if (!data?.ok) return null
  const viaApp = data.control_via === 'smartlife'
  const share = data.tasks.filter(t => t.kind === 'share')
  const unshare = data.tasks.filter(t => t.kind === 'unshare')

  return (
    <div className="bg-white border border-emerald-200 rounded-2xl p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="font-bold text-gray-800">📱 Наемателите управляват от Smart Life</h3>
          <p className="text-xs text-gray-500 mt-0.5 max-w-2xl">
            Споделяш им уредите с отметка „Наемателят може да го управлява“. Порталът им показва консумацията и състоянието, а бутоните са в Smart Life.
            Така няма ограничение в броя уреди и не се харчи лимитът на Tuya.
          </p>
        </div>
        <select value={data.control_via} onChange={e => setMode(e.target.value)}
          className="border rounded-lg px-2 py-1 text-sm">
          <option value="smartlife">Управление: Smart Life</option>
          <option value="app">Управление: през портала (Tuya API)</option>
        </select>
      </div>

      {viaApp && (
        <details className="text-xs text-gray-600 bg-gray-50 rounded-lg p-3">
          <summary className="cursor-pointer font-semibold text-gray-700">Как се споделя</summary>
          <ul className="list-disc pl-5 mt-2 space-y-1">
            <li><b>Апартаментът е отделен „Home“:</b> Профил → Управление на дома → домът на апартамента → Добави член → имейлът/телефонът на наемателя. Получава всички уреди в този дом.</li>
            <li><b>Иначе по уред:</b> отваряш уреда → молив/⋮ горе вдясно → Сподели уреда (Share Device) → имейлът/телефонът.</li>
            <li>Наемателят трябва да има профил в Smart Life със същия имейл/телефон.</li>
            <li>При изнасяне: махаш члена от дома или споделянето от същото място и натискаш „Махнах го“ тук.</li>
          </ul>
        </details>
      )}

      {msg && <div className="text-sm text-red-700">{msg}</div>}

      {viaApp && share.length === 0 && unshare.length === 0 && (
        <div className="text-sm text-gray-500">✅ Няма какво да се споделя или маха.</div>
      )}

      {viaApp && share.map(t => (
        <div key={'s' + t.contract_id} className="border rounded-xl p-3 text-sm space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div><b>Сподели</b> · {t.address} · {t.tenant_name || 'наемател'}</div>
            <button onClick={() => mark(t.contract_id, 'shared')} disabled={!t.account}
              title={t.account ? '' : 'Първо трябва акаунтът на наемателя в Smart Life'}
              className="px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-semibold disabled:opacity-40">
              ✓ Споделих го
            </button>
          </div>
          <div className="text-gray-700">
            Smart Life на наемателя:{' '}
            {t.account
              ? <b>{t.account}</b>
              : (
                <span className="inline-flex flex-wrap items-center gap-1">
                  <span className="text-amber-700">още не го е написал в портала</span>
                  <input value={accounts[t.contract_id] ?? ''} placeholder={t.contact || 'имейл или телефон'}
                    onChange={e => setAccounts(a => ({ ...a, [t.contract_id]: e.target.value }))}
                    className="border rounded px-2 py-0.5 text-xs w-48" />
                  <button onClick={() => saveAccount(t.contract_id)} className="text-blue-700 underline text-xs">запази</button>
                </span>
              )}
          </div>
          <ul className="text-xs text-gray-600 list-disc pl-5">
            {t.devices.map(d => (
              <li key={d.id}>{d.name}{d.risk && <span className="text-amber-700"> — ⚠️ {d.risk}</span>}</li>
            ))}
          </ul>
        </div>
      ))}

      {unshare.map(t => (
        <div key={'u' + t.contract_id} className="border border-amber-300 bg-amber-50 rounded-xl p-3 text-sm flex flex-wrap items-center justify-between gap-2">
          <div>
            <b>Махни споделянето</b> · {t.address} · {t.tenant_name || 'бивш наемател'}
            {t.account && <> · <span className="text-gray-600">{t.account}</span></>}
            <div className="text-xs text-amber-800">Договорът е прекратен, а уредите още са споделени.</div>
          </div>
          <button onClick={() => mark(t.contract_id, 'unshared')}
            className="px-3 py-1.5 rounded-lg bg-amber-600 text-white text-xs font-semibold">✓ Махнах го</button>
        </div>
      ))}
    </div>
  )
}

export default function Smart({ API }) {
  const [devices, setDevices]     = useState([])
  const [properties, setProperties] = useState([])
  const [showAdd, setShowAdd]     = useState(false)
  const [confirmDel, setConfirmDel] = useState(null)

  const load = () => {
    apiFetch(`${API}/api/smart/devices`).then(r => r.json()).then(setDevices)
    apiFetch(`${API}/api/properties`).then(r => r.json()).then(setProperties)
  }

  useEffect(() => { load() }, [])

  const changeType = (id, type) => {
    apiFetch(`${API}/api/smart/devices/${id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type }),
    }).then(load)
  }

  const changeTenantRisky = (id, tenant_control_risky) => {
    apiFetch(`${API}/api/smart/devices/${id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tenant_control_risky: tenant_control_risky ? 1 : 0 }),
    }).then(() => load())
  }

  const changeTenantControl = (id, tenant_control) => {
    apiFetch(`${API}/api/smart/devices/${id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tenant_control: tenant_control ? 1 : 0 }),
    }).then(load)
  }

  const deleteDevice = (id) => {
    apiFetch(`${API}/api/smart/devices/${id}`, { method: 'DELETE' }).then(load)
    setConfirmDel(null)
  }

  return (
    <div className="space-y-6">
      {showAdd && <AddDeviceModal API={API} properties={properties} onClose={() => setShowAdd(false)} onSaved={load} />}

      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-2xl font-bold text-gray-800">⚡ Смарт устройства</h2>
          <p className="text-sm text-gray-500 mt-0.5">Управление и мониторинг на smart бушони по апартаменти</p>
        </div>
        <button onClick={() => setShowAdd(true)}
          className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold rounded-xl">
          + Добави устройство
        </button>
      </div>

      <SharingPanel API={API} reloadKey={devices} />

      {devices.length === 0 ? (
        <div className="bg-white border border-dashed border-gray-300 rounded-2xl p-12 text-center text-gray-400">
          <div className="text-4xl mb-3">⚡</div>
          <div className="font-semibold text-gray-600 mb-1">Няма добавени устройства</div>
          <div className="text-sm">Добави tongou бушон с неговия Tuya Device ID</div>
        </div>
      ) : (
        <div className="grid gap-5 md:grid-cols-2">
          {devices.map(dev =>
            dev.type === 'lock'
              ? <LockCard key={dev.id} device={dev} API={API} properties={properties} onDelete={id => setConfirmDel(id)} />
              : <DeviceCard key={dev.id} device={dev} API={API} properties={properties} onDelete={id => setConfirmDel(id)} onTypeChange={changeType} onTenantControl={changeTenantControl} onTenantRisky={changeTenantRisky} />
          )}
        </div>
      )}

      {confirmDel && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-2xl shadow-2xl p-6 max-w-sm w-full">
            <div className="font-bold text-gray-900 mb-2">Премахни устройство?</div>
            <div className="text-sm text-gray-500 mb-5">Устройството ще бъде премахнато от Skyrent (не от Smart Life).</div>
            <div className="flex gap-3 justify-end">
              <button onClick={() => setConfirmDel(null)} className="px-4 py-2 text-sm bg-gray-100 hover:bg-gray-200 rounded-lg">Не</button>
              <button onClick={() => deleteDevice(confirmDel)} className="px-4 py-2 text-sm font-bold bg-red-600 hover:bg-red-700 text-white rounded-lg">Премахни</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
