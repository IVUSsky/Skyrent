import { apiFetch } from '../api'
import React, { useState, useEffect, useCallback } from 'react'

const fmt = (n) => (n || 0).toLocaleString('bg-BG', { minimumFractionDigits: 0, maximumFractionDigits: 0 })

const BG_MONTHS = ['Януари','Февруари','Март','Април','Май','Юни','Юли','Август','Септември','Октомври','Ноември','Декември']

function monthLabel(ym) {
  if (!ym) return ''
  const [y, m] = ym.split('-')
  return `${BG_MONTHS[parseInt(m) - 1]} ${y}`
}

const PAYMENT_TYPE_LABELS = {
  'брой':        '💵 В брой',
  'друга_сметка': '🏦 Друга сметка',
  'банков':      '🏛️ Банков импорт',
}

export default function Tenants({ API }) {
  const today = new Date()
  const defaultMonth = today.toISOString().slice(0, 7)

  const [view, setView]   = useState('month') // 'month' | 'year'
  const [year, setYear]   = useState(today.getFullYear())
  const [matrix, setMatrix] = useState(null)
  const [matrixLoading, setMatrixLoading] = useState(false)

  const [month, setMonth] = useState(defaultMonth)
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)

  // Contact editing
  const [editingContact, setEditingContact] = useState(null)
  const [contactForm, setContactForm] = useState({ email: '', телефон: '' })
  const [savingContact, setSavingContact] = useState(false)

  // Manual payment marking
  const [markingPaid, setMarkingPaid] = useState(null) // property id
  const [markForm, setMarkForm] = useState({ amount: '', payment_type: 'брой', notes: '' })
  const [savingMark, setSavingMark] = useState(false)

  const [toast, setToast] = useState(null)
  const [diag, setDiag]   = useState(null)
  const [showDiag, setShowDiag] = useState(false)

  const showToast = (msg, type = 'success') => {
    setToast({ msg, type })
    setTimeout(() => setToast(null), 4000)
  }

  const load = useCallback(() => {
    setLoading(true)
    apiFetch(`${API}/api/properties/rent-status?month=${month}`)
      .then(r => r.json())
      .then(d => { setData(d); setLoading(false) })
      .catch(e => { setError(e.message); setLoading(false) })
    apiFetch(`${API}/api/properties/rent-diagnostics?month=${month}`)
      .then(r => r.json())
      .then(setDiag)
      .catch(() => setDiag(null))
  }, [API, month])

  useEffect(() => { load() }, [load])

  const loadMatrix = useCallback(() => {
    setMatrixLoading(true)
    apiFetch(`${API}/api/properties/rent-matrix?year=${year}`)
      .then(r => r.json())
      .then(d => { setMatrix(d); setMatrixLoading(false) })
      .catch(() => setMatrixLoading(false))
  }, [API, year])

  useEffect(() => { if (view === 'year') loadMatrix() }, [view, loadMatrix])

  const jumpToMonth = (ym) => {
    setMonth(ym)
    setView('month')
  }

  const acceptPrepaid = (prop) => {
    apiFetch(`${API}/api/properties/${prop.property_id}/mark-paid`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        month,
        amount: prop.expected,
        payment_type: 'друга_сметка',
        notes: `Платил предварително на ${prop.дата} (банков превод ${prop.сума}€)`,
      }),
    })
      .then(r => r.json())
      .then(data => {
        if (!data.ok) throw new Error(data.error || 'Неуспешно записване')
        load(); showToast(`✅ ${prop.адрес} — маркиран като платен`)
      })
      .catch(e => showToast('Грешка: ' + e.message, 'error'))
  }

  const openContact = (prop) => {
    setEditingContact(prop.id)
    setMarkingPaid(null)
    setContactForm({ email: prop.email || '', телефон: prop['телефон'] || '' })
  }

  const saveContact = (propId) => {
    setSavingContact(true)
    apiFetch(`${API}/api/properties/${propId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(contactForm),
    })
      .then(r => r.json())
      .then(data => {
        if (!data.success) throw new Error(data.error || 'Неуспешно записване')
        setSavingContact(false); setEditingContact(null); load(); showToast('Контактите са запазени')
      })
      .catch(e => { setSavingContact(false); showToast('Грешка: ' + e.message, 'error') })
  }

  const openMarkPaid = (prop) => {
    setMarkingPaid(prop.id)
    setEditingContact(null)
    setMarkForm({ amount: prop['наем'] || '', payment_type: 'брой', notes: '' })
  }

  const saveMarkPaid = (propId) => {
    setSavingMark(true)
    apiFetch(`${API}/api/properties/${propId}/mark-paid`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ month, ...markForm, amount: Number(markForm.amount) || 0 }),
    })
      .then(r => r.json())
      .then(data => {
        if (!data.ok) throw new Error(data.error || 'Неуспешно записване')
        setSavingMark(false); setMarkingPaid(null); load(); showToast('Плащането е записано')
      })
      .catch(e => { setSavingMark(false); showToast('Грешка: ' + e.message, 'error') })
  }

  const unmarkPaid = (propId) => {
    apiFetch(`${API}/api/properties/${propId}/mark-paid?month=${month}`, { method: 'DELETE' })
      .then(r => r.json())
      .then(data => {
        if (!data.ok) throw new Error(data.error || 'Неуспешно премахване')
        load(); showToast('Плащането е премахнато')
      })
      .catch(e => showToast('Грешка: ' + e.message, 'error'))
  }

  // Прилага новите правила за разпознаване върху вече импортираните преводи
  // (име на наемател, месец от основанието, „наем + депозит"). Първо преглед.
  const [rederiving, setRederiving] = useState(false)
  const rederive = async () => {
    setRederiving(true)
    try {
      const from = month.slice(0, 7)
      const [y, m] = from.split('-').map(Number); const prev = `${m === 1 ? y - 1 : y}-${String(m === 1 ? 12 : m - 1).padStart(2, '0')}`
      const dry = await apiFetch(`${API}/api/import/transactions/rederive?dry=1`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ from: prev }) }).then(r => r.json())
      if (!dry.ok) { showToast(dry.error || 'Грешка', 'error'); return }
      if (!dry.changed) { showToast('Нищо за преизчисляване — всичко е разпознато'); return }
      const lines = dry.changes.slice(0, 12).map(c => `• ${c.контрагент}: ${c.what}${c.from ? ` ${c.from}` : ''} → ${c.to}`).join('\n')
      if (!window.confirm(`Ще се променят ${dry.changed} превода (от ${prev} нататък):\n\n${lines}${dry.changed > 12 ? '\n…' : ''}\n\nПродължи?`)) return
      const r = await apiFetch(`${API}/api/import/transactions/rederive`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ from: prev }) }).then(r => r.json())
      showToast(r.ok ? `Преизчислени ${r.changed} превода` : (r.error || 'Грешка'), r.ok ? 'success' : 'error')
      load()
    } catch (e) { showToast(e.message, 'error') }
    finally { setRederiving(false) }
  }

  // Дубликати от двоен импорт (същият превод веднъж без име, веднъж с име /
  // главни vs малки букви). Първо преглед на двойките, после изтриване.
  const [deduping, setDeduping] = useState(false)
  const dedupe = async () => {
    setDeduping(true)
    try {
      const [y, m] = month.slice(0, 7).split('-').map(Number); const prev = `${m === 1 ? y - 1 : y}-${String(m === 1 ? 12 : m - 1).padStart(2, '0')}`
      const body = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ from: prev }) }
      const dry = await apiFetch(`${API}/api/import/transactions/dedupe?dry=1`, body).then(r => r.json())
      if (!dry.ok) { showToast(dry.error || 'Грешка', 'error'); return }
      if (!dry.found) { showToast('Няма дубликати от двоен импорт — двойните плащания са реални отделни преводи'); return }
      const lines = dry.pairs.slice(0, 12).map(p => `• ${p.дата} ${Number(p.сума).toFixed(2)} ${p.currency || 'EUR'}: махам „${p.drop.контрагент || '(без име)'}", остава „${p.keep.контрагент}"`).join('\n')
      if (!window.confirm(`Намерени ${dry.found} дубликата от двоен импорт (от ${prev} нататък):\n\n${lines}${dry.found > 12 ? '\n…' : ''}\n\nИзтрий ги?`)) return
      const r = await apiFetch(`${API}/api/import/transactions/dedupe`, body).then(r => r.json())
      showToast(r.ok ? `Изтрити ${r.deleted} дубликата` : (r.error || 'Грешка'), r.ok ? 'success' : 'error')
      load()
    } catch (e) { showToast(e.message, 'error') }
    finally { setDeduping(false) }
  }

  // ── Напомняния за забавен наем ──────────────────────────────────────────
  // Нищо не тръгва от само себе си: сървърът подготвя писмото, то се вижда
  // на екрана и Иво натиска „Изпрати" за всеки човек поотделно. Дотук този
  // бутон пращаше веднага при клик, а „до всички" включваше и хората, чийто
  // падеж още не е дошъл.
  const [reminders, setReminders] = useState(null)   // { month_label, rows } | null
  const [reminderBusy, setReminderBusy] = useState(null)  // property_id в изпращане
  const [reminderEdits, setReminderEdits] = useState({})  // поправки по текста
  const [openLetter, setOpenLetter] = useState(null)      // кое писмо е разгънато

  const loadReminders = (ids) => {
    const q = ids && ids.length ? `&ids=${ids.join(',')}` : ''
    return apiFetch(`${API}/api/email/reminders?month=${month}${q}`)
      .then(r => r.json())
      .then(d => {
        if (d.error) { showToast('Грешка: ' + d.error, 'error'); return null }
        setReminders({ month_label: d.month_label, rows: d.reminders || [] })
        return d.reminders || []
      })
      .catch(e => { showToast('Грешка: ' + e.message, 'error'); return null })
  }

  const openReminder = (prop) => {
    setReminderEdits({}); setOpenLetter(prop.id)
    loadReminders([prop.id]).then(rows => {
      if (rows && !rows.length) showToast(`${prop['адрес']} не е в списъка на закъснелите`, 'error')
    })
  }

  const openAllReminders = () => {
    setReminderEdits({}); setOpenLetter(null)
    loadReminders(null).then(rows => {
      if (rows && !rows.length) showToast('Няма закъснели наеми за този месец')
    })
  }

  const sendReminder = (row, force = false) => {
    const edit = reminderEdits[row.property_id] || {}
    setReminderBusy(row.property_id)
    apiFetch(`${API}/api/email/reminder`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        property_id: row.property_id,
        month,
        to: edit.email ?? row.email,
        subject: edit.subject ?? row.subject,
        body: edit.body ?? row.body,
        force,
      }),
    })
      .then(r => r.json().then(d => ({ status: r.status, d })))
      .then(({ status, d }) => {
        setReminderBusy(null)
        if (d.ok) {
          showToast(`Напомняне изпратено до ${row.tenant || row.email}`)
          setReminders(prev => prev && {
            ...prev,
            rows: prev.rows.map(r => r.property_id === row.property_id
              ? { ...r, already_sent_at: 'сега', already_sent_to: d.to } : r),
          })
          setOpenLetter(null)
        } else if (status === 409 && d.already_sent_at && !force) {
          if (confirm(`${d.error}.\n\nДа се изпрати ли повторно?`)) sendReminder(row, true)
        } else {
          showToast('Грешка: ' + (d.error || 'неизвестна'), 'error')
        }
      })
      .catch(e => { setReminderBusy(null); showToast('Грешка: ' + e.message, 'error') })
  }

  const sendSmsReminder = (prop) => {
    const text = encodeURIComponent(`Здравейте, ${prop['наемател']}. Напомняме за наема за ${monthLabel(month)} — ${fmt(prop['наем'])} €. Моля, наредете плащането. Sky Capital`)
    window.open(`sms:${prop['телефон']}?body=${text}`)
  }

  if (view === 'month' && loading) return <div className="flex justify-center py-16 text-gray-500 text-lg">Зарежда...</div>
  if (view === 'month' && error) return <div className="bg-red-50 text-red-700 p-4 rounded-lg">Грешка: {error}</div>

  const props = data?.properties || []
  const paid = props.filter(p => p.is_paid)
  // Длъжник е само този, чийто падеж е минал. Останалите още не дължат —
  // Стефан плаща към 15-о, Атанас към 18-о; на 7-о число не са закъснели.
  // Имот с наем 0 (напр. паркомясто) не влиза никъде.
  const unpaidAll = props.filter(p => !p.is_paid && !p.no_rent)
  const unpaid    = unpaidAll.filter(p => p.is_overdue !== false)
  const upcoming  = unpaidAll.filter(p => p.is_overdue === false)
  const totalExpected = props.reduce((s, p) => s + (p['наем'] || 0), 0)
  // Събран НАЕМ: по имот до размера на наема. Надплатеното (депозит в същия
  // превод, предплащане) се брои отделно — иначе излизаше „Не са платили: −374 €"
  // и 103% при 5 неплатили.
  const totalPaid     = props.reduce((s, p) => s + (p.paid_amount || 0), 0)
  const rentCollected = props.reduce((s, p) => s + Math.min(p.paid_amount || 0, p['наем'] || 0) + ((p.is_paid && !(p.paid_amount > 0)) ? (p['наем'] || 0) : 0), 0)
  const overpaid      = props.reduce((s, p) => s + Math.max((p.paid_amount || 0) - (p['наем'] || 0), 0), 0)
  const unpaidAmount  = unpaid.reduce((s, p) => s + (p['наем'] || 0), 0)
  const upcomingAmount = upcoming.reduce((s, p) => s + (p['наем'] || 0), 0)

  const tableProps = {
    API, month,
    onEdit: openContact, onReminder: openReminder, onSms: sendSmsReminder,
    editingContact, contactForm, setContactForm,
    onSaveContact: saveContact, onCancelContact: () => setEditingContact(null), savingContact,
    markingPaid, markForm, setMarkForm,
    onOpenMarkPaid: openMarkPaid, onSaveMarkPaid: saveMarkPaid,
    onCancelMarkPaid: () => setMarkingPaid(null), savingMark,
    onUnmark: unmarkPaid,
  }

  return (
    <div className="fin-surface">
      {toast && (
        <div className={`fixed top-4 right-4 z-50 px-5 py-3 rounded-xl shadow-lg text-white text-sm font-medium ${
          toast.type === 'error' ? 'bg-red-600' : 'bg-green-600'
        }`}>
          {toast.msg}
        </div>
      )}

      {reminders && (
        <ReminderPanel
          data={reminders} busy={reminderBusy}
          edits={reminderEdits} setEdits={setReminderEdits}
          open={openLetter} setOpen={setOpenLetter}
          onSend={sendReminder} onClose={() => setReminders(null)}
        />
      )}

      <div className="flex items-center justify-between mb-6 flex-wrap gap-3">
        <h2 className="text-2xl font-bold text-gray-800">Наематели — плащания</h2>
        <div className="flex items-center gap-3 flex-wrap">
          <div className="inline-flex rounded-lg border border-gray-300 overflow-hidden text-sm">
            <button onClick={() => setView('month')}
              className={`px-3 py-1.5 ${view === 'month' ? 'bg-blue-600 text-white' : 'bg-white text-gray-700 hover:bg-gray-50'}`}>
              📅 По месец
            </button>
            <button onClick={() => setView('year')}
              className={`px-3 py-1.5 border-l border-gray-300 ${view === 'year' ? 'bg-blue-600 text-white' : 'bg-white text-gray-700 hover:bg-gray-50'}`}>
              🗓️ Цяла година
            </button>
          </div>

          {view === 'month' ? (
            <div className="flex items-center gap-2">
              <label className="text-sm text-gray-600 font-medium">Месец:</label>
              <input
                type="month"
                value={month}
                onChange={e => setMonth(e.target.value)}
                className="border border-gray-300 rounded-lg px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
          ) : (
            <div className="flex items-center gap-2">
              <label className="text-sm text-gray-600 font-medium">Година:</label>
              <select value={year} onChange={e => setYear(Number(e.target.value))}
                className="border border-gray-300 rounded-lg px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
                {[today.getFullYear() + 1, today.getFullYear(), today.getFullYear() - 1, today.getFullYear() - 2, today.getFullYear() - 3].map(y => (
                  <option key={y} value={y}>{y}</option>
                ))}
              </select>
            </div>
          )}

          {view === 'month' && (
            <button onClick={rederive} disabled={rederiving}
              title="Прилага новите правила върху вече импортираните преводи: имот по име на наемател, месец от основанието (напр. SEPTEMVRI 2026 на 31.08 → септември), наем + депозит → наем. Първо показва какво ще промени."
              className="flex items-center gap-2 px-4 py-2 text-sm font-medium bg-white border border-gray-300 hover:bg-gray-50 text-gray-700 rounded-lg disabled:opacity-50">
              {rederiving ? '…' : '🔄 Преразпознай преводите'}
            </button>
          )}
          {view === 'month' && unpaid.some(p => p.email) && (
            <button
              onClick={openAllReminders}
              title="Показва закъснелите и писмото за всеки. Нищо не тръгва, докато не натиснеш „Изпрати“ за конкретния човек."
              className="flex items-center gap-2 px-4 py-2 text-sm font-medium bg-orange-600 hover:bg-orange-700 text-white rounded-lg">
              📧 Напомняния за закъснелите ({unpaid.filter(p => p.email).length})
            </button>
          )}
        </div>
      </div>

      {view === 'year' && (
        <YearMatrix matrix={matrix} loading={matrixLoading} onCellClick={jumpToMonth} />
      )}

      {view === 'month' && (<>


      {/* Summary cards */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-6">
        <div className="bg-blue-50 border border-blue-200 rounded-xl p-4">
          <div className="text-xs font-semibold text-gray-500 uppercase tracking-wider">Очакван наем</div>
          <div className="text-2xl font-bold text-blue-700 mt-1">{fmt(totalExpected)} €</div>
          <div className="text-xs text-gray-500">{props.length} наематели</div>
        </div>
        <div className="bg-green-50 border border-green-200 rounded-xl p-4">
          <div className="text-xs font-semibold text-gray-500 uppercase tracking-wider">Събран наем</div>
          <div className="text-2xl font-bold text-green-700 mt-1">{fmt(rentCollected)} €</div>
          <div className="text-xs text-gray-500">
            {paid.length} наематели
            {overpaid > 0.5 && <span className="ml-1 text-emerald-700" title="Над наема (депозит в същия превод или предплащане) — не влиза в събрания наем">· +{fmt(overpaid)} € надплатено</span>}
          </div>
        </div>
        <div className={`border rounded-xl p-4 ${unpaidAmount > 0 ? 'bg-red-50 border-red-200' : 'bg-green-50 border-green-200'}`}>
          <div className="text-xs font-semibold text-gray-500 uppercase tracking-wider">Не са платили</div>
          <div className={`text-2xl font-bold mt-1 ${unpaidAmount > 0 ? 'text-red-700' : 'text-green-700'}`}>{fmt(unpaidAmount)} €</div>
          <div className="text-xs text-gray-500">{unpaid.length} наематели</div>
        </div>
        <div className="bg-gray-50 border border-gray-200 rounded-xl p-4">
          <div className="text-xs font-semibold text-gray-500 uppercase tracking-wider">Събираемост</div>
          <div className="text-2xl font-bold text-gray-700 mt-1">
            {totalExpected > 0 ? Math.min(100, Math.round((rentCollected / totalExpected) * 100)) : 0}%
          </div>
          <div className="text-xs text-gray-500">за {monthLabel(month)} · общо получено {fmt(totalPaid)} €</div>
        </div>
      </div>

      {/* Diagnostics */}
      {diag && (diag.summary.duplicates_count + diag.summary.prepaid_count + diag.summary.unassigned_count + diag.summary.miscategorized_count) > 0 && (
        <div className="mb-6 border border-amber-300 bg-amber-50 rounded-xl overflow-hidden">
          <button onClick={() => setShowDiag(v => !v)}
            className="w-full flex items-center justify-between px-5 py-3 text-left hover:bg-amber-100 transition-colors">
            <div className="flex items-center gap-2">
              <span className="text-lg">🔍</span>
              <span className="font-semibold text-amber-800">Диагностика — {monthLabel(month)}</span>
              <span className="text-xs text-amber-700">
                {diag.summary.duplicates_count > 0    && <span className="ml-2 px-2 py-0.5 rounded-full bg-red-100 text-red-700">⚠ {diag.summary.duplicates_count} възможен дубликат</span>}
                {diag.summary.prepaid_count > 0       && <span className="ml-2 px-2 py-0.5 rounded-full bg-green-100 text-green-700">⏪ {diag.summary.prepaid_count} платил предварително</span>}
                {diag.summary.unassigned_count > 0    && <span className="ml-2 px-2 py-0.5 rounded-full bg-yellow-100 text-yellow-700">❓ {diag.summary.unassigned_count} неприсвоени</span>}
                {diag.summary.miscategorized_count > 0 && <span className="ml-2 px-2 py-0.5 rounded-full bg-orange-100 text-orange-700">🔀 {diag.summary.miscategorized_count} сбъркана категория</span>}
              </span>
            </div>
            <span className="text-amber-600 text-sm">{showDiag ? '▲ Скрий' : '▼ Покажи'}</span>
          </button>

          {showDiag && (
            <div className="px-5 pb-5 space-y-4">
              {/* Duplicates */}
              {diag.duplicates.length > 0 && (
                <div className="bg-white border border-red-200 rounded-lg overflow-hidden">
                  <div className="px-3 py-2 bg-red-50 border-b border-red-200 text-sm font-semibold text-red-800 flex flex-wrap items-center justify-between gap-2">
                    <span>⚠ Възможен дубликат — {diag.duplicates.length} имот(а) с ≥2 плащания за този месец</span>
                    <button onClick={dedupe} disabled={deduping}
                      title="Същият банков превод, влязъл два пъти от двата експорта на ProBanking (веднъж без име / с главни букви). Показва двойките преди да изтрие. Реалните двойни преводи (наем + депозит) не се пипат."
                      className="px-3 py-1 text-xs font-medium bg-white border border-red-300 hover:bg-red-100 text-red-800 rounded-lg disabled:opacity-50">
                      {deduping ? '…' : '🧹 Премахни дубликатите от двоен импорт'}
                    </button>
                  </div>
                  <div className="divide-y divide-gray-100 text-sm">
                    {diag.duplicates.map(d => (
                      <div key={d.property_id} className="px-3 py-2">
                        <div className="flex justify-between items-baseline">
                          <div>
                            <span className="font-medium text-gray-800">{d.адрес}</span>
                            <span className="text-gray-500 text-xs ml-2">{d.наемател}</span>
                          </div>
                          <div className="text-xs">
                            Очакван: <strong>{fmt(d.expected)} €</strong>
                            <span className="mx-2">·</span>
                            Платено: <strong className={d.over_expected ? 'text-red-700' : 'text-gray-700'}>
                              {d.total.toLocaleString('bg-BG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €
                            </strong>
                            <span className="ml-1 text-gray-400">({d.tx_count} тx)</span>
                          </div>
                        </div>
                        <div className="mt-1 ml-3 text-xs text-gray-600 space-y-0.5">
                          {d.txs.map(t => (
                            <div key={t.id}>
                              • <span className="text-gray-500">{t.дата}</span>{' '}
                              <strong>{t.сума.toLocaleString('bg-BG', { minimumFractionDigits: 2 })} €</strong>
                              {' — '}<span className="text-gray-500">{t.контрагент}</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Prepaid */}
              {diag.prepaid.length > 0 && (
                <div className="bg-white border border-green-200 rounded-lg overflow-hidden">
                  <div className="px-3 py-2 bg-green-50 border-b border-green-200 text-sm font-semibold text-green-800">
                    ⏪ Платил предварително — {diag.prepaid.length} имот(а) платили в {diag.prevMonth} за {month}
                  </div>
                  <div className="divide-y divide-gray-100 text-sm">
                    {diag.prepaid.map(p => (
                      <div key={p.property_id} className="px-3 py-2 flex justify-between items-center">
                        <div>
                          <div>
                            <span className="font-medium text-gray-800">{p.адрес}</span>
                            <span className="text-gray-500 text-xs ml-2">{p.наемател}</span>
                          </div>
                          <div className="text-xs text-gray-600 mt-0.5">
                            Платен на <strong>{p.дата}</strong> — {p.сума.toLocaleString('bg-BG', { minimumFractionDigits: 2 })} €
                            <span className="text-gray-400 ml-1">(очакван {fmt(p.expected)} €)</span>
                          </div>
                        </div>
                        <button onClick={() => acceptPrepaid(p)}
                          className="px-3 py-1 text-xs bg-green-600 text-white rounded hover:bg-green-700 whitespace-nowrap">
                          ✅ Маркирай платил
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Unassigned */}
              {diag.unassigned.length > 0 && (
                <div className="bg-white border border-yellow-300 rounded-lg overflow-hidden">
                  <div className="px-3 py-2 bg-yellow-50 border-b border-yellow-300 text-sm font-semibold text-yellow-800">
                    ❓ Неприсвоени — {diag.unassigned.length} наемни транзакции без имот
                  </div>
                  <div className="divide-y divide-gray-100 text-sm">
                    {diag.unassigned.map(t => (
                      <div key={t.id} className="px-3 py-2 text-xs">
                        <span className="text-gray-500">{t.дата}</span>{' '}
                        <strong className="text-gray-700">{t.сума.toLocaleString('bg-BG', { minimumFractionDigits: 2 })} €</strong>
                        {' — '}<strong className="text-gray-800">{t.контрагент}</strong>
                        <div className="text-gray-500 truncate">{t.основание}</div>
                      </div>
                    ))}
                    <div className="px-3 py-2 text-xs text-gray-500 bg-gray-50">
                      💡 Открий ги в Tab Импорт и им присвой имот.
                    </div>
                  </div>
                </div>
              )}

              {/* Miscategorized */}
              {diag.miscategorized.length > 0 && (
                <div className="bg-white border border-orange-300 rounded-lg overflow-hidden">
                  <div className="px-3 py-2 bg-orange-50 border-b border-orange-300 text-sm font-semibold text-orange-800">
                    🔀 Възможно сбъркана категория — {diag.miscategorized.length} тx от контрагент който прилича на наемател
                  </div>
                  <div className="divide-y divide-gray-100 text-sm">
                    {diag.miscategorized.map(t => (
                      <div key={t.tx_id} className="px-3 py-2 text-xs">
                        <span className="text-gray-500">{t.дата}</span>{' '}
                        <strong className="text-gray-700">{t.сума.toLocaleString('bg-BG', { minimumFractionDigits: 2 })} €</strong>
                        {' — '}<strong className="text-gray-800">{t.контрагент}</strong>
                        <span className="ml-2 px-1.5 py-0.5 rounded bg-gray-100 text-gray-600">{t.категория}</span>
                        <div className="text-gray-500 truncate">{t.основание}</div>
                        <div className="text-blue-600 mt-0.5">→ Препоръка: имот <strong>{t.suggest_адрес}</strong> (промени категорията на "наем" в Tab Импорт)</div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {unpaid.length > 0 && (
        <div className="mb-6">
          <h3 className="text-base font-bold text-red-700 mb-3 flex items-center gap-2">
            ❌ Закъснели ({unpaid.length}) · {fmt(unpaidAmount)} €
          </h3>
          <TenantTable rows={unpaid} {...tableProps} />
        </div>
      )}

      {upcoming.length > 0 && (
        <div className="mb-6">
          <h3 className="text-base font-bold text-amber-700 mb-3 flex items-center gap-2">
            ⏳ Предстои да платят ({upcoming.length}) · {fmt(upcomingAmount)} €
            <span className="text-xs font-normal text-gray-500">— падежът им още не е минал</span>
          </h3>
          <TenantTable rows={upcoming} {...tableProps} />
        </div>
      )}

      {paid.length > 0 && (
        <div>
          <h3 className="text-base font-bold text-green-700 mb-3 flex items-center gap-2">
            ✅ Платили ({paid.length})
          </h3>
          <TenantTable rows={paid} {...tableProps} />
        </div>
      )}

      {props.length === 0 && (
        <div className="bg-gray-50 rounded-xl border border-gray-200 p-8 text-center text-gray-400">
          <div className="text-3xl mb-2">🏠</div>
          <div>Няма активни имоти с наематели.</div>
        </div>
      )}
      </>)}
    </div>
  )
}

// Сумата от колона „Платено“ — обща за таблицата и телефонните карти
function PaidAmount({ prop }) {
  if (!prop.is_paid) return <span className="text-gray-300">—</span>
  return (
    <div className="flex flex-col items-end">
      {prop.prepaid && !(prop.paid_amount > 0)
        ? <span className="text-emerald-700 font-bold">⏩ предплатено</span>
        : <span className="text-green-700 font-bold">{(prop.paid_amount || 0).toLocaleString('bg-BG')} €</span>}
      {prop.tx_count >= 2 && (
        <span
          className="mt-0.5 text-[10px] text-amber-700 bg-amber-100 border border-amber-300 px-1.5 py-0.5 rounded-full cursor-help"
          title={
            (prop.bank_txs || [])
              .map(t => `${t.дата}: ${Number(t.сума).toLocaleString('bg-BG',{minimumFractionDigits:2})} €  (${t.контрагент})`)
              .join('\n')
          }>
          ⚠ {prop.tx_count} плащания
        </span>
      )}
    </div>
  )
}

// Статусът / начинът на плащане — дума + цвят (обща за таблицата и картите)
function PaymentBadge({ prop }) {
  return prop.manual_payment
    ? <span className="inline-block bg-purple-50 text-purple-700 border border-purple-200 text-xs px-2 py-0.5 rounded-full">
        {prop.manual_payment.payment_type === 'брой' ? '💵 В брой' : '🏦 Друга сметка'}
      </span>
    : prop.invoice_payment && !(prop.tx_count > 0)
      ? <span className="inline-block bg-indigo-50 text-indigo-700 border border-indigo-200 text-xs px-2 py-0.5 rounded-full" title={`Платена фактура · ${prop.invoice_payment.paid_at || ''}`}>
          {prop.invoice_payment.payment_method === 'stripe' ? '💳 Карта (портал)' : prop.invoice_payment.payment_method === 'cash' ? '💵 Фактура · в брой' : '🧾 Фактура · платена'}
        </span>
    : prop.prepaid
      ? <span className="inline-block bg-emerald-50 text-emerald-700 border border-emerald-200 text-xs px-2 py-0.5 rounded-full">⏩ Предплатено</span>
    : prop.is_paid
      ? <span className="inline-block bg-blue-50 text-blue-700 border border-blue-200 text-xs px-2 py-0.5 rounded-full">🏛️ Банков импорт</span>
      : prop.is_overdue === false
        ? <span className="inline-block bg-amber-50 text-amber-700 border border-amber-200 text-xs px-2 py-0.5 rounded-full" title={`Плаща до ${prop.due_day || 5}-то число`}>⏳ до {prop.due_day || 5}-то</span>
        : <span className="inline-block bg-red-50 text-red-700 border border-red-200 text-xs px-2 py-0.5 rounded-full">❌ Не е платил</span>
}

// Телефонен изглед (под 900px): карта на наемател със сумата отгоре и бутони
// за пръст (поне 44px) — „Платил“, обаждане, SMS, имейл напомняне, контакти.
// Същите действия и форми като в таблицата; таблицата на десктоп не се пипа.
function TenantCards({
  rows,
  onEdit, onReminder, onSms,
  editingContact, contactForm, setContactForm, onSaveContact, onCancelContact, savingContact,
  markingPaid, markForm, setMarkForm, onOpenMarkPaid, onSaveMarkPaid, onCancelMarkPaid, savingMark,
  onUnmark,
}) {
  const btn = 'inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3 rounded-lg text-sm font-medium border whitespace-nowrap'
  const input = 'w-full min-h-[44px] border rounded-lg px-3 text-base focus:outline-none focus:ring-2'
  return (
    <div className="space-y-2 min-[900px]:hidden">
      {rows.map(prop => {
        const phone = String(prop['телефон'] || '').trim()
        // Само първият номер, ако са записани няколко („0888…, 0899…“)
        const tel = (phone.split(/[,;/]|\sили\s/)[0] || '').replace(/[^\d+]/g, '')
        return (
          <div key={prop.id} className="bg-white rounded-xl shadow-sm border border-gray-100 p-3.5">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="font-semibold text-gray-800 leading-snug break-words">{prop['адрес']}</div>
                <div className="text-sm text-gray-500 mt-0.5 break-words">
                  {[prop['наемател'], prop['район']].filter(Boolean).join(' · ')}
                </div>
              </div>
              <div className="text-right shrink-0">
                <div className="font-semibold text-blue-700 whitespace-nowrap tabular-nums">
                  {(prop['наем'] || 0).toLocaleString('bg-BG')} €
                </div>
                <div className="text-[11px] text-gray-400">очакван</div>
              </div>
            </div>

            <div className="flex items-center justify-between gap-3 mt-2.5">
              <PaymentBadge prop={prop} />
              {prop.is_paid && <div className="text-sm"><PaidAmount prop={prop} /></div>}
            </div>

            {editingContact === prop.id ? (
              <div className="mt-3 space-y-2">
                <input type="email" multiple inputMode="email"
                  title="Един или няколко адреса, разделени със запетая"
                  value={contactForm.email}
                  onChange={e => setContactForm(f => ({ ...f, email: e.target.value }))}
                  placeholder="email@example.com"
                  className={`${input} border-blue-300 focus:ring-blue-500`} />
                <input type="tel" inputMode="tel"
                  value={contactForm.телефон}
                  onChange={e => setContactForm(f => ({ ...f, телефон: e.target.value }))}
                  placeholder="+359..."
                  className={`${input} border-blue-300 focus:ring-blue-500`} />
                <div className="grid grid-cols-2 gap-2">
                  <button onClick={() => onSaveContact(prop.id)} disabled={savingContact}
                    className={`${btn} bg-blue-600 border-blue-600 text-white disabled:opacity-50`}>
                    {savingContact ? '...' : 'Запази'}
                  </button>
                  <button onClick={onCancelContact} className={`${btn} bg-gray-50 border-gray-200 text-gray-700`}>Отказ</button>
                </div>
              </div>
            ) : markingPaid === prop.id ? (
              <div className="mt-3 space-y-2">
                <div className="grid grid-cols-2 gap-2">
                  <input type="number" inputMode="decimal" min="0" step="0.01"
                    value={markForm.amount}
                    onChange={e => setMarkForm(f => ({ ...f, amount: e.target.value }))}
                    placeholder="Сума €"
                    className={`${input} border-green-300 focus:ring-green-500`} />
                  <select value={markForm.payment_type}
                    onChange={e => setMarkForm(f => ({ ...f, payment_type: e.target.value }))}
                    className={`${input} border-green-300 focus:ring-green-500 bg-white`}>
                    <option value="брой">💵 В брой</option>
                    <option value="друга_сметка">🏦 Друга сметка</option>
                  </select>
                </div>
                <input type="text"
                  value={markForm.notes}
                  onChange={e => setMarkForm(f => ({ ...f, notes: e.target.value }))}
                  placeholder="Бележка (по желание)"
                  className={`${input} border-green-300 focus:ring-green-500`} />
                <div className="grid grid-cols-2 gap-2">
                  <button onClick={() => onSaveMarkPaid(prop.id)} disabled={savingMark}
                    className={`${btn} bg-green-600 border-green-600 text-white disabled:opacity-50`}>
                    {savingMark ? '...' : '✅ Запази'}
                  </button>
                  <button onClick={onCancelMarkPaid} className={`${btn} bg-gray-50 border-gray-200 text-gray-700`}>Отказ</button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap gap-2 mt-3 pt-3 border-t border-gray-100">
                {!prop.is_paid && (
                  <button onClick={() => onOpenMarkPaid(prop)}
                    className={`${btn} flex-1 bg-green-50 border-green-300 text-green-700`}>
                    ✅ Платил
                  </button>
                )}
                {prop.manual_payment && (
                  <button onClick={() => onUnmark(prop.id)} title="Премахни ръчното маркиране"
                    className={`${btn} bg-gray-50 border-gray-300 text-gray-600`}>
                    ↩️ Отмени
                  </button>
                )}
                {tel && (
                  <a href={`tel:${tel}`} title={`Обади се на ${phone}`} aria-label="Обади се"
                    className={`${btn} bg-white border-gray-200 text-gray-700 no-underline`}>
                    📞
                  </a>
                )}
                {!prop.is_paid && tel && (
                  <button onClick={() => onSms(prop)} title="SMS напомняне (отваря съобщенията)" aria-label="SMS напомняне"
                    className={`${btn} bg-blue-50 border-blue-200 text-blue-700`}>
                    💬
                  </button>
                )}
                {prop.is_overdue && prop.email && (
                  <button onClick={() => onReminder(prop)} title="Прегледай и изпрати напомняне" aria-label="Имейл напомняне"
                    className={`${btn} bg-orange-50 border-orange-200 text-orange-700`}>
                    📧
                  </button>
                )}
                <button onClick={() => onEdit(prop)} title="Редактирай контакти" aria-label="Редактирай контакти"
                  className={`${btn} bg-white border-gray-200 text-gray-500`}>
                  ✏️
                </button>
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}

function TenantTable(props) {
  return (<>
    <div className="max-[899px]:hidden"><TenantTableDesktop {...props} /></div>
    <TenantCards {...props} />
  </>)
}

function TenantTableDesktop({
  rows,
  onEdit, onReminder, onSms,
  editingContact, contactForm, setContactForm, onSaveContact, onCancelContact, savingContact,
  markingPaid, markForm, setMarkForm, onOpenMarkPaid, onSaveMarkPaid, onCancelMarkPaid, savingMark,
  onUnmark,
}) {
  return (
    <div className="bg-white rounded-xl shadow overflow-hidden">
      <table className="min-w-full divide-y divide-gray-200 text-sm">
        <thead className="bg-gray-50">
          <tr>
            {['Имот', 'Наемател', 'Очакван (€)', 'Платено (€)', 'Начин', 'Email / Тел.', 'Действия'].map(h => (
              <th key={h} className="px-3 py-3 text-left text-xs font-semibold text-gray-500 uppercase tracking-wider whitespace-nowrap">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-gray-100">
          {rows.map((prop, i) => (
            <React.Fragment key={prop.id}>
              <tr className={i % 2 === 0 ? 'bg-white' : 'bg-gray-50'}>
                {/* Имот */}
                <td className="px-3 py-3 text-xs max-w-[160px]">
                  <div className="font-medium text-gray-800 truncate">{prop['адрес']}</div>
                  <div className="text-gray-400">{prop['район']}</div>
                </td>

                {/* Наемател */}
                <td className="px-3 py-3 font-medium text-gray-800 whitespace-nowrap">{prop['наемател']}</td>

                {/* Очакван наем */}
                <td className="px-3 py-3 text-right font-medium text-blue-700 whitespace-nowrap">
                  {(prop['наем'] || 0).toLocaleString('bg-BG')} €
                </td>

                {/* Платено */}
                <td className="px-3 py-3 text-right font-medium whitespace-nowrap">
                  <PaidAmount prop={prop} />
                </td>

                {/* Начин на плащане */}
                <td className="px-3 py-3 whitespace-nowrap">
                  <PaymentBadge prop={prop} />
                </td>

                {/* Email / Тел. */}
                <td className="px-3 py-3 text-xs max-w-[180px]">
                  {editingContact === prop.id ? (
                    <div className="flex flex-col gap-1">
                      {/* multiple — фактурата може да отива на няколко адреса
                          (parseRecipients реже по „,“ и „;“). Без него браузърът
                          огражда в червено всичко с запетая, макар да се записва. */}
                      <input
                        type="email"
                        multiple
                        title="Един или няколко адреса, разделени със запетая"
                        value={contactForm.email}
                        onChange={e => setContactForm(f => ({ ...f, email: e.target.value }))}
                        placeholder="email@example.com, втори@example.com"
                        className="border border-blue-300 rounded px-2 py-1 text-xs focus:outline-none focus:ring-1 focus:ring-blue-500"
                      />
                      <input
                        type="tel"
                        value={contactForm.телефон}
                        onChange={e => setContactForm(f => ({ ...f, телефон: e.target.value }))}
                        placeholder="+359..."
                        className="border border-blue-300 rounded px-2 py-1 text-xs focus:outline-none focus:ring-1 focus:ring-blue-500"
                      />
                    </div>
                  ) : (
                    <div className="space-y-0.5">
                      <div className={prop.email ? 'text-gray-700' : 'text-gray-300 italic'}>{prop.email || '—'}</div>
                      <div className={prop['телефон'] ? 'text-gray-700' : 'text-gray-300 italic'}>{prop['телефон'] || '—'}</div>
                    </div>
                  )}
                </td>

                {/* Действия */}
                <td className="px-3 py-3 min-w-[180px]">
                  {editingContact === prop.id ? (
                    <div className="flex gap-1">
                      <button onClick={() => onSaveContact(prop.id)} disabled={savingContact}
                        className="px-2 py-1 text-xs bg-blue-600 text-white rounded hover:bg-blue-700 disabled:opacity-50">
                        {savingContact ? '...' : 'Запази'}
                      </button>
                      <button onClick={onCancelContact}
                        className="px-2 py-1 text-xs bg-gray-100 text-gray-700 rounded hover:bg-gray-200">
                        Отказ
                      </button>
                    </div>
                  ) : markingPaid === prop.id ? (
                    <div className="space-y-1 min-w-[200px]">
                      <div className="flex gap-1">
                        <input
                          type="number"
                          value={markForm.amount}
                          onChange={e => setMarkForm(f => ({ ...f, amount: e.target.value }))}
                          placeholder="Сума €"
                          className="w-20 border border-green-300 rounded px-2 py-1 text-xs focus:outline-none focus:ring-1 focus:ring-green-500"
                          min="0" step="0.01"
                        />
                        <select
                          value={markForm.payment_type}
                          onChange={e => setMarkForm(f => ({ ...f, payment_type: e.target.value }))}
                          className="border border-green-300 rounded px-1 py-1 text-xs focus:outline-none focus:ring-1 focus:ring-green-500"
                        >
                          <option value="брой">💵 В брой</option>
                          <option value="друга_сметка">🏦 Друга сметка</option>
                        </select>
                      </div>
                      <input
                        type="text"
                        value={markForm.notes}
                        onChange={e => setMarkForm(f => ({ ...f, notes: e.target.value }))}
                        placeholder="Бележка (по желание)"
                        className="w-full border border-green-300 rounded px-2 py-1 text-xs focus:outline-none focus:ring-1 focus:ring-green-500"
                      />
                      <div className="flex gap-1">
                        <button onClick={() => onSaveMarkPaid(prop.id)} disabled={savingMark}
                          className="px-2 py-1 text-xs bg-green-600 text-white rounded hover:bg-green-700 disabled:opacity-50">
                          {savingMark ? '...' : '✅ Запази'}
                        </button>
                        <button onClick={onCancelMarkPaid}
                          className="px-2 py-1 text-xs bg-gray-100 text-gray-700 rounded hover:bg-gray-200">
                          Отказ
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex gap-1 flex-wrap">
                      {/* Mark as paid (manual) — only for non-bank-paid */}
                      {!prop.is_paid && (
                        <button onClick={() => onOpenMarkPaid(prop)}
                          className="flex items-center gap-1 px-2 py-1 text-xs bg-green-50 border border-green-300 text-green-700 rounded hover:bg-green-100 whitespace-nowrap font-medium">
                          ✅ Маркирай платил
                        </button>
                      )}
                      {/* Unmark manual payment */}
                      {prop.manual_payment && (
                        <button onClick={() => onUnmark(prop.id)}
                          title="Премахни ръчното маркиране"
                          className="flex items-center gap-1 px-2 py-1 text-xs bg-gray-50 border border-gray-300 text-gray-600 rounded hover:bg-red-50 hover:border-red-300 hover:text-red-600 whitespace-nowrap">
                          ↩️ Отмени
                        </button>
                      )}
                      {/* Edit contact */}
                      <button onClick={() => onEdit(prop)}
                        title="Редактирай контакти"
                        className="p-1 text-gray-400 hover:text-blue-600 rounded">
                        ✏️
                      </button>
                      {/* Напомняне по имейл — само за закъснелите */}
                      {prop.is_overdue && prop.email && (
                        <button onClick={() => onReminder(prop)}
                          title="Прегледай и изпрати напомняне"
                          className="flex items-center gap-1 px-2 py-1 text-xs bg-orange-50 border border-orange-200 text-orange-700 rounded hover:bg-orange-100 whitespace-nowrap">
                          📧
                        </button>
                      )}
                      {/* SMS reminder */}
                      {!prop.is_paid && prop['телефон'] && (
                        <button onClick={() => onSms(prop)}
                          title="Изпрати SMS напомняне"
                          className="flex items-center gap-1 px-2 py-1 text-xs bg-blue-50 border border-blue-200 text-blue-700 rounded hover:bg-blue-100 whitespace-nowrap">
                          💬
                        </button>
                      )}
                    </div>
                  )}
                </td>
              </tr>
            </React.Fragment>
          ))}
        </tbody>
      </table>
    </div>
  )
}

// ── Year matrix ────────────────────────────────────────────────
const MONTH_SHORT = ['Яну','Фев','Мар','Апр','Май','Юни','Юли','Авг','Сеп','Окт','Ное','Дек']

function YearMatrix({ matrix, loading, onCellClick }) {
  if (loading)  return <div className="flex justify-center py-16 text-gray-500 text-lg">Зарежда...</div>
  if (!matrix)  return <div className="py-12 text-center text-gray-400">Няма данни.</div>
  if (!matrix.properties.length) return (
    <div className="bg-gray-50 rounded-xl border border-gray-200 p-8 text-center text-gray-400">
      <div className="text-3xl mb-2">🏠</div>
      <div>Няма активни имоти с наематели.</div>
    </div>
  )

  const cellClass = (c) => {
    if (c.is_future) return 'bg-gray-50 text-gray-300'
    if (c.is_paid) return c.prepaid ? 'bg-emerald-50 text-emerald-600' : c.manual ? 'bg-purple-100 text-purple-700' : 'bg-green-100 text-green-700'
    return 'bg-red-50 text-red-700'
  }
  const cellIcon = (c) => {
    if (c.is_future) return '·'
    if (c.is_paid)   return c.prepaid ? '⏩' : c.manual ? '💵' : '✓'
    return '✗'
  }

  const { summary } = matrix
  const collectibilityPct = Math.round((summary.collectibility || 0) * 100)

  // Per-month totals across all properties
  const monthTotals = Array.from({ length: 12 }, (_, i) => {
    const ym = `${matrix.year}-${String(i + 1).padStart(2, '0')}`
    let paid = 0, unpaid = 0, isFuture = false
    matrix.properties.forEach(p => {
      const c = p.cells[i]
      if (c.is_future) { isFuture = true; return }
      if (c.is_paid) paid++; else unpaid++
    })
    return { ym, paid, unpaid, isFuture }
  })

  return (
    <div>
      {/* Year summary cards */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-6">
        <div className="bg-blue-50 border border-blue-200 rounded-xl p-4">
          <div className="text-xs font-semibold text-gray-500 uppercase tracking-wider">Очакван за {matrix.year}</div>
          <div className="text-2xl font-bold text-blue-700 mt-1">{summary.totalExpected.toLocaleString('bg-BG', { maximumFractionDigits: 0 })} €</div>
          <div className="text-xs text-gray-500">до момента</div>
        </div>
        <div className="bg-green-50 border border-green-200 rounded-xl p-4">
          <div className="text-xs font-semibold text-gray-500 uppercase tracking-wider">Събрано</div>
          <div className="text-2xl font-bold text-green-700 mt-1">{summary.totalCollected.toLocaleString('bg-BG', { maximumFractionDigits: 0 })} €</div>
        </div>
        <div className="bg-red-50 border border-red-200 rounded-xl p-4">
          <div className="text-xs font-semibold text-gray-500 uppercase tracking-wider">Неплатени месеци</div>
          <div className="text-2xl font-bold text-red-700 mt-1">{summary.totalUnpaidCells}</div>
          <div className="text-xs text-gray-500">общо имот×месец</div>
        </div>
        <div className="bg-gray-50 border border-gray-200 rounded-xl p-4">
          <div className="text-xs font-semibold text-gray-500 uppercase tracking-wider">Събираемост</div>
          <div className="text-2xl font-bold text-gray-700 mt-1">{collectibilityPct}%</div>
          <div className="text-xs text-gray-500">{matrix.year}</div>
        </div>
      </div>

      {/* Matrix */}
      <div className="bg-white rounded-xl shadow overflow-x-auto">
        <table className="min-w-full text-sm">
          <thead className="bg-gray-50">
            <tr>
              <th className="sticky left-0 bg-gray-50 px-3 py-2 text-left text-xs font-semibold text-gray-500 uppercase tracking-wider z-10 border-r">Имот / Наемател</th>
              {MONTH_SHORT.map((m, i) => (
                <th key={m} className={`px-2 py-2 text-center text-xs font-semibold uppercase tracking-wider ${matrix.currentMonth === `${matrix.year}-${String(i + 1).padStart(2, '0')}` ? 'text-blue-700 bg-blue-50' : 'text-gray-500'}`}>
                  {m}
                </th>
              ))}
              <th className="px-3 py-2 text-right text-xs font-semibold text-gray-500 uppercase tracking-wider whitespace-nowrap">Платено / Очакван</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {matrix.properties.map((p, i) => (
              <tr key={p.id} className={i % 2 === 0 ? 'bg-white' : 'bg-gray-50'}>
                <td className="sticky left-0 px-3 py-2 border-r text-xs max-w-[200px]"
                  style={{ backgroundColor: i % 2 === 0 ? '#fff' : '#f9fafb' }}>
                  <div className="font-medium text-gray-800 truncate">{p.адрес}</div>
                  <div className="text-gray-400 truncate">{p.наемател}</div>
                  <div className="text-blue-600 mt-0.5">{fmt(p.наем)} €/мес</div>
                </td>
                {p.cells.map((c) => (
                  <td key={c.месец} className="px-1 py-1 text-center">
                    <button
                      onClick={() => !c.is_future && onCellClick(c.месец)}
                      disabled={c.is_future}
                      title={
                        c.is_future ? 'Бъдещ месец'
                        : c.is_paid
                          ? `${c.месец}: ${c.paid_amount.toLocaleString('bg-BG', { minimumFractionDigits: 2 })} €${c.tx_count > 1 ? ` (${c.tx_count} тx)` : ''}${c.manual ? ' [ръчно]' : ''}`
                          : `${c.месец}: НЕПЛАТЕН (очакван ${fmt(p.наем)} €)`
                      }
                      className={`w-8 h-7 rounded text-xs font-bold ${cellClass(c)} ${c.is_future ? 'cursor-default' : 'cursor-pointer hover:ring-2 hover:ring-blue-400'} ${c.tx_count > 1 ? 'ring-1 ring-amber-400' : ''}`}>
                      {cellIcon(c)}
                    </button>
                  </td>
                ))}
                <td className="px-3 py-2 text-right whitespace-nowrap text-xs">
                  <div className="font-bold text-green-700">{p.collected.toLocaleString('bg-BG', { maximumFractionDigits: 0 })} €</div>
                  <div className="text-gray-500">от {p.expected.toLocaleString('bg-BG', { maximumFractionDigits: 0 })} €</div>
                  {p.unpaid_months > 0 && (
                    <div className="text-red-600 mt-0.5">⚠ {p.unpaid_months} неплат.</div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot className="bg-gray-50 border-t-2 border-gray-200">
            <tr>
              <td className="sticky left-0 bg-gray-50 px-3 py-2 border-r text-xs font-bold text-gray-600 uppercase tracking-wider">Общо по месец</td>
              {monthTotals.map(m => (
                <td key={m.ym} className="px-1 py-2 text-center text-xs">
                  {m.isFuture ? <span className="text-gray-300">—</span> : (
                    <div>
                      <div className="text-green-700 font-bold">{m.paid}</div>
                      {m.unpaid > 0 && <div className="text-red-600">−{m.unpaid}</div>}
                    </div>
                  )}
                </td>
              ))}
              <td className="px-3 py-2"></td>
            </tr>
          </tfoot>
        </table>
      </div>

      {/* Legend */}
      <div className="mt-3 flex flex-wrap gap-3 text-xs text-gray-600">
        <span className="inline-flex items-center gap-1"><span className="inline-block w-5 h-5 bg-green-100 text-green-700 rounded text-center font-bold">✓</span> Платил (банков превод)</span>
        <span className="inline-flex items-center gap-1"><span className="inline-block w-5 h-5 bg-purple-100 text-purple-700 rounded text-center">💵</span> Ръчно маркиран (брой / друга сметка)</span>
        <span className="inline-flex items-center gap-1"><span className="inline-block w-5 h-5 bg-red-50 text-red-700 rounded text-center font-bold">✗</span> Неплатен</span>
        <span className="inline-flex items-center gap-1"><span className="inline-block w-5 h-5 bg-green-100 ring-1 ring-amber-400 rounded text-center text-green-700 font-bold">✓</span> ≥2 транзакции (възможен дубликат)</span>
        <span className="ml-auto text-gray-400">💡 Кликни клетка → отвори месеца за детайл</span>
      </div>
    </div>
  )
}

// ── Напомняния за забавен наем ───────────────────────────────────────────
// Преглед преди изпращане. Писмото е видимо и поправимо; изпращането е по
// един човек. Банковото извлечение се качва на ръка, затова един ред може
// да е „закъснял" само защото преводът още не е разпознат — за това служат
// и предупреждението, и възможността писмото да се пренапише.
function ReminderPanel({ data, busy, edits, setEdits, open, setOpen, onSend, onClose }) {
  const rows = data.rows || []
  const edit = (id, field, value) => setEdits(prev => ({ ...prev, [id]: { ...(prev[id] || {}), [field]: value } }))
  const val  = (row, field) => (edits[row.property_id]?.[field] ?? row[field]) || ''

  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-start justify-center overflow-y-auto py-10 px-4"
         onClick={onClose}>
      <div className="bg-white rounded-xl shadow-2xl w-full max-w-3xl" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between px-5 py-4 border-b border-gray-200">
          <div>
            <h3 className="text-lg font-bold text-gray-800">Напомняния за забавен наем</h3>
            <div className="text-xs text-gray-500">{data.month_label} · {rows.length} {rows.length === 1 ? 'закъснял' : 'закъснели'}</div>
          </div>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-700 text-xl leading-none px-2">×</button>
        </div>

        {!rows.length ? (
          <div className="p-8 text-center text-gray-500">Няма закъснели наеми за този месец. 🎉</div>
        ) : (
          <div className="divide-y divide-gray-100 max-h-[70vh] overflow-y-auto">
            {rows.map(row => {
              const isOpen = open === row.property_id
              return (
                <div key={row.property_id} className="px-5 py-3">
                  <div className="flex items-center gap-3 flex-wrap">
                    <div className="flex-1 min-w-[200px]">
                      <div className="font-semibold text-gray-800">{row.tenant || '— без име —'}</div>
                      <div className="text-xs text-gray-500">
                        {row.address} · {row.amount.toLocaleString('bg-BG', { minimumFractionDigits: 2 })} € ·
                        {' '}падеж {row.due_date} ({row.days_late} {row.days_late === 1 ? 'ден' : 'дни'} закъснение)
                      </div>
                      {row.already_sent_at && (
                        <div className="text-xs text-amber-700 mt-0.5">
                          ✓ вече е изпратено {row.already_sent_at === 'сега' ? 'сега' : `на ${row.already_sent_at}`}
                          {row.already_sent_to ? ` до ${row.already_sent_to}` : ''}
                        </div>
                      )}
                      {row.blocked && <div className="text-xs text-red-600 mt-0.5">⛔ {row.blocked}</div>}
                    </div>
                    <button onClick={() => setOpen(isOpen ? null : row.property_id)}
                      className="px-3 py-1.5 text-xs border border-gray-300 rounded-lg hover:bg-gray-50 text-gray-700">
                      {isOpen ? 'Скрий писмото' : '👁 Виж писмото'}
                    </button>
                    <button onClick={() => onSend(row)} disabled={!row.can_send || busy === row.property_id}
                      title={row.blocked || 'Изпраща писмото до наемателя'}
                      className="px-3 py-1.5 text-xs font-medium bg-orange-600 text-white rounded-lg hover:bg-orange-700 disabled:opacity-40 disabled:cursor-not-allowed">
                      {busy === row.property_id ? 'Изпраща…' : '📧 Изпрати'}
                    </button>
                  </div>

                  {isOpen && (
                    <div className="mt-3 space-y-2 bg-gray-50 border border-gray-200 rounded-lg p-3">
                      <label className="block">
                        <span className="text-xs font-semibold text-gray-600">До</span>
                        <input value={val(row, 'email')} onChange={e => edit(row.property_id, 'email', e.target.value)}
                          className="w-full border border-gray-300 rounded px-2 py-1 text-sm mt-0.5" />
                      </label>
                      <label className="block">
                        <span className="text-xs font-semibold text-gray-600">Тема</span>
                        <input value={val(row, 'subject')} onChange={e => edit(row.property_id, 'subject', e.target.value)}
                          className="w-full border border-gray-300 rounded px-2 py-1 text-sm mt-0.5" />
                      </label>
                      <label className="block">
                        <span className="text-xs font-semibold text-gray-600">Текст</span>
                        <textarea rows={10} value={val(row, 'body')} onChange={e => edit(row.property_id, 'body', e.target.value)}
                          className="w-full border border-gray-300 rounded px-2 py-1 text-sm mt-0.5 font-mono" />
                      </label>
                      <div className="text-xs text-gray-500">
                        Поправките важат само за това писмо.
                      </div>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
