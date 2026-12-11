import { apiFetch, authUrl } from '../api'
import React, { useState, useEffect, useCallback } from 'react'

const BG_MONTHS = ['Януари','Февруари','Март','Април','Май','Юни','Юли','Август','Септември','Октомври','Ноември','Декември']
function monthLabel(ym) {
  if (!ym) return ''
  const [y, m] = ym.split('-')
  return `${BG_MONTHS[parseInt(m) - 1]} ${y}`
}
function fmtMoney(n) {
  return Number(n || 0).toLocaleString('bg-BG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}
function fmtDate(d) {
  if (!d) return '—'
  return new Date(d).toLocaleDateString('bg-BG')
}

export default function Invoices({ API, role }) {
  const defaultMonth = new Date().toISOString().slice(0, 7)

  // Filters & search
  const [filterMonth, setFilterMonth] = useState(defaultMonth)
  const [filterType, setFilterType]   = useState('')        // '' | 'invoice' | 'credit_note'
  const [filterPaid, setFilterPaid]   = useState('')        // '' | 'paid' | 'unpaid' (клиентски филтър)
  const PAY_LABEL = { stripe: 'карта (Stripe)', bank: 'банка', cash: 'в брой', other: 'друго' }
  const markPaid = (inv, method) => {
    apiFetch(`${API}/api/invoices/${inv.id}/mark-paid`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ payment_method: method }) })
      .then(r => r.json()).then(d => { if (d.ok) { showToast(`№ ${inv.invoice_number} — платена (${PAY_LABEL[method]})`); load() } else showToast(d.error || 'Грешка', 'error') })
      .catch(e => showToast(e.message, 'error'))
  }
  const unmarkPaid = (inv) => {
    apiFetch(`${API}/api/invoices/${inv.id}/unmark-paid`, { method: 'POST' })
      .then(r => r.json()).then(d => { if (d.ok) { showToast(`№ ${inv.invoice_number} — върната в неплатени`); load() } else showToast(d.error || 'Грешка', 'error') })
      .catch(e => showToast(e.message, 'error'))
  }
  const [search, setSearch]           = useState('')
  const [dateFrom, setDateFrom]       = useState('')
  const [dateTo, setDateTo]           = useState('')
  const [useMonthFilter, setUseMonthFilter] = useState(true)
  const [sort, setSort]       = useState('issued_at')
  const [sortDir, setSortDir] = useState('desc')
  const [cardMore, setCardMore] = useState(null) // телефон: картата с отворени „⋯“ действия

  // Data
  const [invoices, setInvoices]       = useState([])
  const [properties, setProperties]   = useState([])
  const [loading, setLoading]         = useState(true)
  const [toast, setToast]             = useState(null)

  // Депозити по действащи договори, за които още няма фактура
  const [depositPending, setDepositPending] = useState([])
  const [depositModal, setDepositModal]     = useState(null)
  const [depositForm, setDepositForm]       = useState({ amount: 0, withVat: false })

  // Actions
  const [generating, setGenerating]   = useState(null)
  const [sending, setSending]         = useState(null)
  const [sendingKontrolisi, setSendingKontrolisi] = useState(null)
  const [kontrolisiEmail, setKontrolisiEmail] = useState('')

  // Modals
  const [recipientModal, setRecipientModal] = useState(null)
  const [recipientForm, setRecipientForm]   = useState({ name: '', address: '', eik: '', mol: '' })
  const [cnModal, setCnModal]               = useState(null)
  const [cnForm, setCnForm]                 = useState({ reason: '', notes: '' })
  const [editModal, setEditModal]           = useState(null)
  const [editForm, setEditForm]             = useState({})

  const showToast = (msg, type = 'success') => {
    setToast({ msg, type })
    setTimeout(() => setToast(null), 4000)
  }

  const buildQuery = useCallback(() => {
    const p = new URLSearchParams()
    if (useMonthFilter && filterMonth) p.set('month', filterMonth)
    if (filterType)   p.set('type', filterType)
    if (search)       p.set('q', search)
    if (!useMonthFilter && dateFrom) p.set('from', dateFrom)
    if (!useMonthFilter && dateTo)   p.set('to', dateTo)
    p.set('sort', sort)
    p.set('dir', sortDir)
    return p.toString()
  }, [filterMonth, filterType, search, dateFrom, dateTo, useMonthFilter, sort, sortDir])

  const load = useCallback(() => {
    setLoading(true)
    Promise.all([
      apiFetch(`${API}/api/invoices?${buildQuery()}`).then(r => r.json()),
      apiFetch(`${API}/api/properties`).then(r => r.json()),
      apiFetch(`${API}/api/invoices/deposit-pending`).then(r => r.json()).catch(() => ({ contracts: [] })),
    ]).then(([inv, props, dep]) => {
      setInvoices(Array.isArray(inv) ? inv : [])
      setProperties(props)
      setDepositPending(dep?.contracts || [])
      setLoading(false)
    }).catch(e => { setLoading(false); showToast(e.message, 'error') })
  }, [API, buildQuery])

  useEffect(() => { load() }, [load])

  useEffect(() => {
    apiFetch(`${API}/api/settings`).then(r => r.json()).then(d => {
      if (d.kontrolisi_email) setKontrolisiEmail(d.kontrolisi_email)
    }).catch(() => {})
  }, [API])

  const toggleSort = (col) => {
    if (sort === col) setSortDir(d => d === 'asc' ? 'desc' : 'asc')
    else { setSort(col); setSortDir('desc') }
  }
  const SortIcon = ({ col }) => sort === col ? (sortDir === 'asc' ? ' ▲' : ' ▼') : ' ⇅'

  // Properties eligible for invoicing
  const invoiceProps = properties.filter(p => p['статус'] === '✅' && p['наемател'])
  const enabledProps = invoiceProps.filter(p => p.invoice_enabled)

  // Check which props already have RENT invoice for current month. Само наем —
  // интернет/депозит фактурите за същия имот и месец не са „фактура за наема"
  // (иначе имот с платен интернет през Stripe изчезва от „Без фактура").
  const invoiceMap = {}
  invoices.forEach(inv => {
    if (inv.type === 'invoice' && (!inv.product || inv.product === 'наем')) invoiceMap[`${inv.property_id}_${inv.month}`] = inv
  })

  const toggleInvoiceEnabled = (propId, enabled) => {
    apiFetch(`${API}/api/properties/${propId}`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ invoice_enabled: enabled ? 1 : 0 }),
    }).then(() => load())
  }

  const toggleVatExempt = (propId, exempt) => {
    apiFetch(`${API}/api/properties/${propId}`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ vat_exempt: exempt ? 1 : 0 }),
    }).then(() => load())
  }

  const toggleStripeEnabled = (propId, enabled) => {
    apiFetch(`${API}/api/properties/${propId}`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ stripe_enabled: enabled ? 1 : 0 }),
    }).then(() => load())
  }

  const openRecipient = (prop) => {
    let rec = {}
    try { rec = JSON.parse(prop.invoice_recipient || '{}') } catch {}
    setRecipientForm({ name: rec.name || prop['наемател'] || '', address: rec.address || '', eik: rec.eik || '', mol: rec.mol || '' })
    setRecipientModal(prop)
  }

  const saveRecipient = () => {
    apiFetch(`${API}/api/properties/${recipientModal.id}`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ invoice_recipient: JSON.stringify(recipientForm) }),
    }).then(() => { setRecipientModal(null); load(); showToast('Данните са запазени') })
  }

  const generate = (prop) => {
    setGenerating(prop.id)
    apiFetch(`${API}/api/invoices/generate`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ property_id: prop.id, month: filterMonth }),
    })
      .then(r => r.json())
      .then(d => {
        setGenerating(null)
        if (!d.ok) return showToast('Грешка: ' + d.error, 'error')
        const deps = (d.deposit_invoices || []).filter(x => x.id).map(x => x.invoice_number)
        showToast(`Фактура ${d.invoice_number} генерирана` + (deps.length ? ` + депозит (вноска) № ${deps.join(', ')}` : ''))
        load()
      })
      .catch(e => { setGenerating(null); showToast(e.message, 'error') })
  }

  const openDeposit = (c) => {
    // При разсрочване сумата е на ВНОСКАТА, не целият депозит.
    setDepositForm({ amount: c.amount ?? c.deposit, withVat: false })
    setDepositModal(c)
  }

  const createDepositInvoice = () => {
    const c = depositModal
    setGenerating('dep-' + c.contract_id)
    apiFetch(`${API}/api/invoices/deposit`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        property_id: c.property_id,
        contract_id: c.contract_id,
        amount: Number(depositForm.amount),
        with_vat: depositForm.withVat,
        // Коя вноска по Чл.13 — без нея пазачът за дубликат би спрял втората.
        deposit_part: c.deposit_part || null,
        // Вноската се води в месеца на своя падеж, не в текущия.
        month: c.due_month || undefined,
      }),
    })
      .then(r => r.json())
      .then(d => {
        setGenerating(null)
        if (d.ok) { setDepositModal(null); showToast(`Фактура ${d.invoice_number} за депозит`); load() }
        else showToast('Грешка: ' + d.error, 'error')
      })
      .catch(e => { setGenerating(null); showToast(e.message, 'error') })
  }

  // Сверява неплатените фактури за наем/депозит с банковите преводи и ръчните
  // плащания (Наематели). Първо преглед, после прилагане.
  const [reconciling, setReconciling] = useState(false)

  // ДДС справка за календарния месец — от сървъра, за да не зависи от филтрите
  const [vat, setVat] = useState(null)
  const [vatOpen, setVatOpen] = useState(false)
  useEffect(() => {
    if (!useMonthFilter || !filterMonth) { setVat(null); return }
    apiFetch(`${API}/api/invoices/vat-summary?month=${filterMonth}&rows=1`)
      .then(r => r.json()).then(d => setVat(d && d.ok ? d : null)).catch(() => setVat(null))
  }, [API, filterMonth, useMonthFilter, invoices])

  // Месечно автоматично издаване (и по желание изпращане) — настройка в базата
  const [auto, setAuto] = useState({ enabled: false, day: 1, send: false, last_run: null })
  const [autoBusy, setAutoBusy] = useState(false)
  useEffect(() => {
    apiFetch(`${API}/api/invoices/auto-monthly`).then(r => r.json()).then(d => { if (d && !d.error) setAuto(d) }).catch(() => {})
  }, [API])
  const saveAuto = (patch) => {
    const next = { ...auto, ...patch }
    setAuto(next)
    apiFetch(`${API}/api/invoices/auto-monthly`, { method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: next.enabled, day: next.day, send: next.send }) })
      .then(r => r.json())
      .then(d => d.ok ? showToast('Записано') : showToast(d.error || 'Грешка', 'error'))
      .catch(e => showToast(e.message, 'error'))
  }
  const runAuto = async () => {
    setAutoBusy(true)
    try {
      const dry = await apiFetch(`${API}/api/invoices/auto-monthly/run?dry=1`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ month: filterMonth }) }).then(r => r.json())
      if (!dry.ok) { showToast(dry.error || 'Грешка', 'error'); return }
      if (!dry.created.length) { showToast(`Няма какво да се издаде за ${monthLabel(filterMonth)} — всички фактури вече са издадени`); return }
      const lines = dry.created.slice(0, 15).map(c => `• ${c.адрес} — ${c.наемател}`).join('\n')
      const willSend = auto.send ? `\n\nЩе бъдат и ИЗПРАТЕНИ по мейл на наемателите.` : ''
      if (!window.confirm(`Ще се издадат ${dry.created.length} фактури за ${monthLabel(filterMonth)}:\n\n${lines}${dry.created.length > 15 ? '\n…' : ''}${willSend}\n\nПродължи?`)) return
      const r = await apiFetch(`${API}/api/invoices/auto-monthly/run`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ month: filterMonth }) }).then(r => r.json())
      if (!r.ok) { showToast(r.error || 'Грешка', 'error'); return }
      let msg = `Издадени ${r.created.length} фактури`
      if (r.deposits?.length) msg += ` + ${r.deposits.length} за вноски по депозит`
      if (r.sent.length) msg += ` • изпратени ${r.sent.length}`
      if (r.errors.length) msg += ` • грешки ${r.errors.length}`
      showToast(msg, r.errors.length ? 'error' : 'success')
      load()
    } catch (e) { showToast(e.message, 'error') }
    finally { setAutoBusy(false) }
  }
  const reconcile = async () => {
    setReconciling(true)
    try {
      const body = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) }
      const dry = await apiFetch(`${API}/api/invoices/reconcile?dry=1`, body).then(r => r.json())
      if (!dry.ok) { showToast(dry.error || 'Грешка', 'error'); return }
      if (!dry.changed) { showToast('Всичко е сверено — няма фактури, покрити от неотразени плащания'); return }
      const lines = dry.changes.slice(0, 15).map(c => `• № ${c.invoice_number} (${c.product}, ${monthLabel(c.month)}) ${fmtMoney(c.total)} € → ${c.action === 'paid' ? `платена ${c.method === 'cash' ? 'в брой' : 'по банка'} ${c.paid_at || ''}` : 'връща се в неплатени (преводът липсва)'}`).join('\n')
      if (!window.confirm(`${dry.changed} фактури ще се променят:\n\n${lines}${dry.changed > 15 ? '\n…' : ''}\n\nПродължи?`)) return
      const r = await apiFetch(`${API}/api/invoices/reconcile`, body).then(r => r.json())
      showToast(r.ok ? `Сверени ${r.changed} фактури` : (r.error || 'Грешка'), r.ok ? 'success' : 'error')
      load()
    } catch (e) { showToast(e.message, 'error') }
    finally { setReconciling(false) }
  }

  const generateAll = () => {
    const toGenerate = enabledProps.filter(p => !invoiceMap[`${p.id}_${filterMonth}`])
    if (!toGenerate.length) { showToast('Всички фактури вече са генерирани'); return }
    toGenerate.forEach(p => generate(p))
  }

  const sendInvoice = (inv) => {
    setSending(inv.id)
    apiFetch(`${API}/api/invoices/${inv.id}/send`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
      .then(r => r.json())
      .then(d => { setSending(null); d.ok ? (showToast('Изпратена успешно'), load()) : showToast('Грешка: ' + d.error, 'error') })
      .catch(e => { setSending(null); showToast(e.message, 'error') })
  }

  const createCreditNote = () => {
    apiFetch(`${API}/api/invoices/${cnModal.id}/credit-note`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(cnForm),
    })
      .then(r => r.json())
      .then(d => { if (d.ok) { setCnModal(null); showToast(`Кредитно известие ${d.invoice_number} генерирано`); load() } else showToast('Грешка: ' + d.error, 'error') })
      .catch(e => showToast(e.message, 'error'))
  }

  const deleteInvoice = (inv) => {
    if (!window.confirm(`Изтриване на ${inv.type === 'credit_note' ? 'кредитно известие' : 'фактура'} ${inv.invoice_number}?`)) return
    apiFetch(`${API}/api/invoices/${inv.id}`, { method: 'DELETE' })
      .then(() => { load(); showToast('Изтрито') })
  }

  const openEdit = (inv) => {
    setEditModal(inv)
    setEditForm({ invoice_number: inv.invoice_number || '', total: inv.total, vat_rate: inv.vat_rate || 0, notes: inv.notes || '', payment_type: inv.payment_type || '', recipient_name: inv.recipient_name || '', recipient_address: inv.recipient_address || '', recipient_eik: inv.recipient_eik || '', recipient_mol: inv.recipient_mol || '' })
  }

  const saveEdit = () => {
    apiFetch(`${API}/api/invoices/${editModal.id}`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(editForm),
    }).then(r => r.json()).then(d => {
      if (d.ok) { setEditModal(null); showToast('Фактурата е обновена'); load() }
      else showToast('Грешка: ' + d.error, 'error')
    })
  }

  const refundInvoice = (inv) => {
    if (!window.confirm(`Възстановяване на плащане за фактура ${inv.invoice_number}?\n\nЩе се извика Stripe refund + автоматично ще се издаде кредитно известие.`)) return
    const reason = window.prompt('Причина за refund:', 'Поискан от клиента') || 'Поискан от клиента'
    apiFetch(`${API}/api/invoices/${inv.id}/refund`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason }),
    })
      .then(r => r.json())
      .then(d => {
        if (d.ok) { showToast(`Refund OK · КИ ${d.credit_note_number}`); load() }
        else showToast('Грешка: ' + (d.error || ''), 'error')
      })
      .catch(e => showToast(e.message, 'error'))
  }

  const sendKontrolisi = (inv) => {
    setSendingKontrolisi(inv.id)
    apiFetch(`${API}/api/invoices/${inv.id}/send-kontrolisi`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
      .then(r => r.json())
      .then(d => { setSendingKontrolisi(null); d.ok ? showToast('Изпратено към Kontrolisi') : showToast('Грешка: ' + d.error, 'error') })
      .catch(e => { setSendingKontrolisi(null); showToast(e.message, 'error') })
  }

  const exportCSV = () => {
    const p = new URLSearchParams()
    if (useMonthFilter && filterMonth) p.set('month', filterMonth)
    if (filterType) p.set('type', filterType)
    if (!useMonthFilter && dateFrom) p.set('from', dateFrom)
    if (!useMonthFilter && dateTo)   p.set('to', dateTo)
    window.open(authUrl(`${API}/api/invoices/export/csv?${p.toString()}`))
  }

  // Summary totals
  const totalInvoices   = invoices.filter(i => i.type === 'invoice')
  const totalCreditNotes = invoices.filter(i => i.type === 'credit_note')
  const sumTotal  = totalInvoices.reduce((s, i) => s + (i.total || 0), 0)
  const sumCN     = totalCreditNotes.reduce((s, i) => s + (i.total || 0), 0)
  const sumNet    = sumTotal - sumCN
  const unpaidInvoices = totalInvoices.filter(i => !i.paid_at)
  const sumUnpaid = unpaidInvoices.reduce((s, i) => s + (i.total || 0), 0)
  const shownInvoices = invoices.filter(i => filterPaid === '' ? true : filterPaid === 'paid' ? (i.type !== 'invoice' || i.paid_at) : (i.type === 'invoice' && !i.paid_at))

  return (
    <div className="fin-surface">
      {toast && (
        <div className={`fixed top-4 right-4 z-50 px-5 py-3 rounded-xl shadow-lg text-white text-sm font-medium ${toast.type === 'error' ? 'bg-red-600' : 'bg-green-600'}`}>
          {toast.msg}
        </div>
      )}

      {/* Header */}
      <div className="iv-mast mb-6">
        <div>
          {/* Жива бройка: издадени фактури и кредитни известия */}
          <div className="iv-mast-eyebrow">
            {(() => {
              const inv = invoices.filter(i => i.type !== 'credit_note')
              const cn  = invoices.length - inv.length
              const a = `${inv.length} ${inv.length === 1 ? 'издадена' : 'издадени'}`
              const b = cn === 1 ? '1 кредитно известие' : `${cn} кредитни известия`
              return cn ? `${a} · ${b}` : a
            })()}
          </div>
          <h2 className="iv-mast-title">Фактури</h2>
        </div>
        <button onClick={exportCSV}
          className="flex items-center gap-2 px-4 py-2 text-sm font-medium bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg">
          📊 Експорт CSV (Controlisy)
        </button>
      </div>

      {/* Property settings panel */}
      <details className="mb-5">
        <summary className="cursor-pointer bg-white rounded-xl shadow border border-gray-100 px-5 py-3 text-sm font-semibold text-gray-700 hover:bg-gray-50 select-none">
          ⚙️ Настройки — кому се издава фактура ({enabledProps.length} активни){auto.enabled ? ' · 🔁 авто на ' + auto.day + '-о число' + (auto.send ? ' + изпращане' : '') : ''}
        </summary>
        <div className="bg-white border border-gray-200 border-t-0 rounded-b-xl px-5 pb-4 pt-2 shadow">
          {/* Месечен автомат — по подразбиране изключен */}
          <div className={`rounded-lg border p-3 mb-2 ${auto.enabled ? 'bg-green-50 border-green-200' : 'border-gray-200'}`}>
            <label className="flex items-start gap-2 cursor-pointer">
              <input type="checkbox" className="mt-0.5" checked={!!auto.enabled} onChange={e => saveAuto({ enabled: e.target.checked })} />
              <span>
                <span className="font-medium text-gray-800">🔁 Издавай наемните фактури автоматично всеки месец</span>
                <span className="block text-xs text-gray-500">За всички имоти от списъка долу. Вече издадена фактура не се дублира. Проверката е всяка сутрин в 07:00.</span>
              </span>
            </label>
            {auto.enabled && (
              <div className="mt-2 ml-6 space-y-2">
                <label className="flex items-center gap-2 text-sm">
                  <span className="text-gray-600">на</span>
                  <select value={auto.day} onChange={e => saveAuto({ day: Number(e.target.value) })}
                    className="border border-gray-300 rounded-lg px-2 py-1 text-sm">
                    {Array.from({ length: 28 }, (_, i) => i + 1).map(d => <option key={d} value={d}>{d}</option>)}
                  </select>
                  <span className="text-gray-600">-о число от месеца</span>
                </label>
                <label className="flex items-start gap-2 cursor-pointer">
                  <input type="checkbox" className="mt-0.5" checked={!!auto.send} onChange={e => saveAuto({ send: e.target.checked })} />
                  <span>
                    <span className="text-gray-800">✉️ и ги изпращай по мейл на наемателите</span>
                    <span className="block text-xs text-gray-500">PDF на имейла на имота (иначе този от договора). Без отметка фактурите само се издават.</span>
                  </span>
                </label>
                <div className="flex items-center gap-2 pt-1">
                  <button onClick={runAuto} disabled={autoBusy}
                    className="px-3 py-1.5 text-xs font-medium bg-white border border-gray-300 hover:bg-gray-50 rounded-lg disabled:opacity-50">
                    {autoBusy ? '…' : `▶️ Пусни сега за ${monthLabel(filterMonth)}`}
                  </button>
                  <span className="text-[11px] text-gray-500">{auto.last_run ? `последно: ${monthLabel(auto.last_run)}` : 'още не е пускано'}</span>
                </div>
              </div>
            )}
          </div>
          <div className="space-y-1 mt-2">
            {invoiceProps.map(prop => {
              let rec = {}
              try { rec = JSON.parse(prop.invoice_recipient || '{}') } catch {}
              return (
                <div key={prop.id} className="flex items-center gap-3 py-1.5 border-b border-gray-100 last:border-0 flex-wrap">
                  <input type="checkbox" checked={!!prop.invoice_enabled}
                    onChange={e => toggleInvoiceEnabled(prop.id, e.target.checked)}
                    className="w-4 h-4 accent-blue-600 cursor-pointer" />
                  <div className="flex-1 text-sm">
                    <span className="font-medium text-gray-800">{prop['адрес']}</span>
                    <span className="text-gray-400 ml-2 text-xs">{prop['наемател']}</span>
                    {prop.invoice_enabled && rec.name && (
                      <span className="text-blue-600 text-xs ml-2">→ {rec.name}{rec.eik ? ` (ЕИК: ${rec.eik})` : ''}</span>
                    )}
                  </div>
                  {/* Показва се и без фактуриране — полето управлява и нетния наем
                      в Анализ → Възвръщаемост, не само ДДС-то по фактурата. */}
                  <label className="text-xs flex items-center gap-1 cursor-pointer select-none" title="Отметни, когато наемът НЕ е с ДДС: освободена доставка по чл. 45 ЗДДС (жилище на физическо лице), плащане в брой или наем, облаган върху физическо лице. Влияе и на доходността в Анализ — без отметка сумата се смята с ДДС и се дели на 1.20.">
                    <input type="checkbox" checked={!!prop.vat_exempt}
                      onChange={e => toggleVatExempt(prop.id, e.target.checked)}
                      className="w-3 h-3 accent-green-600 cursor-pointer" />
                    <span className="text-gray-600">Без ДДС</span>
                  </label>
                  <label className="text-xs flex items-center gap-1 cursor-pointer select-none" title="Ако е изключено, наемателят няма да вижда бутона 'Плати с карта' в портала и autopay се пропуска за този имот">
                    <input type="checkbox" checked={prop.stripe_enabled !== 0}
                      onChange={e => toggleStripeEnabled(prop.id, e.target.checked)}
                      className="w-3 h-3 accent-blue-600 cursor-pointer" />
                    <span className="text-gray-600">💳 Stripe</span>
                  </label>
                  {prop.invoice_enabled && (
                    <button onClick={() => openRecipient(prop)}
                      className="text-xs px-2 py-1 bg-gray-100 hover:bg-blue-50 text-gray-600 hover:text-blue-700 rounded border border-gray-200">
                      👤 Получател
                    </button>
                  )}
                </div>
              )
            })}
          </div>
        </div>
      </details>

      {/* Filters */}
      <div className="bg-white rounded-xl shadow border border-gray-100 p-4 mb-5">
        <div className="flex flex-wrap gap-3 items-end">
          {/* Month vs date range toggle */}
          <div className="flex gap-2">
            <button onClick={() => setUseMonthFilter(true)}
              className={`px-3 py-1.5 text-xs rounded-lg border font-medium ${useMonthFilter ? 'bg-blue-600 text-white border-blue-600' : 'bg-white text-gray-600 border-gray-300'}`}>
              По месец
            </button>
            <button onClick={() => setUseMonthFilter(false)}
              className={`px-3 py-1.5 text-xs rounded-lg border font-medium ${!useMonthFilter ? 'bg-blue-600 text-white border-blue-600' : 'bg-white text-gray-600 border-gray-300'}`}>
              По период
            </button>
          </div>

          {useMonthFilter ? (
            <div className="flex items-center gap-2">
              <label className="text-xs text-gray-500">Месец:</label>
              <input type="month" value={filterMonth} onChange={e => setFilterMonth(e.target.value)}
                className="border border-gray-300 rounded-lg px-2 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
            </div>
          ) : (
            <div className="flex items-center gap-2">
              <label className="text-xs text-gray-500">От:</label>
              <input type="date" value={dateFrom} onChange={e => setDateFrom(e.target.value)}
                className="border border-gray-300 rounded-lg px-2 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
              <label className="text-xs text-gray-500">До:</label>
              <input type="date" value={dateTo} onChange={e => setDateTo(e.target.value)}
                className="border border-gray-300 rounded-lg px-2 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
            </div>
          )}

          {/* Type filter */}
          <div className="flex gap-1">
            {[['', 'Всички'], ['invoice', 'Фактури'], ['credit_note', 'Кредитни известия']].map(([val, label]) => (
              <button key={val} onClick={() => setFilterType(val)}
                className={`px-3 py-1.5 text-xs rounded-lg border font-medium ${filterType === val ? 'bg-blue-600 text-white border-blue-600' : 'bg-white text-gray-600 border-gray-300'}`}>
                {label}
              </button>
            ))}
          </div>
          <div className="flex gap-1">
            {[['', 'Платени и не'], ['paid', '✓ Платени'], ['unpaid', '⏳ Неплатени']].map(([val, label]) => (
              <button key={val} onClick={() => setFilterPaid(val)}
                className={`px-3 py-1.5 text-xs rounded-lg border font-medium ${filterPaid === val ? 'bg-green-600 text-white border-green-600' : 'bg-white text-gray-600 border-gray-300'}`}>
                {label}
              </button>
            ))}
          </div>

          {/* Search */}
          <div className="flex items-center gap-2 flex-1 min-w-[180px]">
            <input type="text" value={search} onChange={e => setSearch(e.target.value)}
              placeholder="🔍 Търси по №, получател..."
              className="w-full border border-gray-300 rounded-lg px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
          </div>

          {/* Generate all */}
          {useMonthFilter && enabledProps.length > 0 && (
            <button onClick={generateAll}
              className="px-4 py-1.5 text-sm font-medium bg-blue-600 hover:bg-blue-700 text-white rounded-lg whitespace-nowrap">
              + Генерирай всички
            </button>
          )}
          {role !== 'broker' && (
            <button onClick={reconcile} disabled={reconciling}
              title="Неплатени фактури за наем/депозит, чиито пари вече са влезли по банка (импорт) или са отбелязани в Наематели → платени. Първо показва какво ще промени."
              className="px-4 py-1.5 text-sm font-medium bg-white border border-gray-300 hover:bg-gray-50 text-gray-700 rounded-lg whitespace-nowrap disabled:opacity-50">
              {reconciling ? '…' : '🔁 Свери с плащанията'}
            </button>
          )}
        </div>
      </div>

      {/* Summary cards */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-3 mb-5">
        <div className="bg-blue-50 border border-blue-200 rounded-xl p-3">
          <div className="text-xs text-gray-500 font-semibold uppercase">Фактури</div>
          <div className="text-xl font-bold text-blue-700">{fmtMoney(sumTotal)} €</div>
          <div className="text-xs text-gray-400">{totalInvoices.length} бр.</div>
        </div>
        <div className="bg-purple-50 border border-purple-200 rounded-xl p-3">
          <div className="text-xs text-gray-500 font-semibold uppercase">Кредитни известия</div>
          <div className="text-xl font-bold text-purple-700">-{fmtMoney(sumCN)} €</div>
          <div className="text-xs text-gray-400">{totalCreditNotes.length} бр.</div>
        </div>
        <div className="bg-green-50 border border-green-200 rounded-xl p-3">
          <div className="text-xs text-gray-500 font-semibold uppercase">Нетно</div>
          <div className="text-xl font-bold text-green-700">{fmtMoney(sumNet)} €</div>
        </div>
        <div className={`border rounded-xl p-3 ${unpaidInvoices.length ? 'bg-amber-50 border-amber-200' : 'bg-green-50 border-green-200'}`}>
          <div className="text-xs text-gray-500 font-semibold uppercase">Неплатени</div>
          <div className={`text-xl font-bold ${unpaidInvoices.length ? 'text-amber-700' : 'text-green-700'}`}>{fmtMoney(sumUnpaid)} €</div>
          <div className="text-xs text-gray-400">{unpaidInvoices.length} бр.</div>
        </div>
        <button type="button" onClick={() => setVatOpen(o => !o)}
          title="Начислен ДДС по издадените документи за календарния месец (по дата на данъчното събитие), минус ДДС по кредитните известия. Не зависи от филтрите."
          className="bg-gray-50 border border-gray-200 hover:bg-gray-100 rounded-xl p-3 text-left">
          <div className="text-xs text-gray-500 font-semibold uppercase">ДДС по издадените</div>
          <div className="text-xl font-bold text-gray-700">
            {fmtMoney(vat ? vat.vat_due : invoices.filter(i => i.type==='invoice').reduce((s,i) => s+(i.vat_amount||0),0) - totalCreditNotes.reduce((s,i) => s+(i.vat_amount||0),0))} €
          </div>
          <div className="text-xs text-gray-400">{vat ? `${vat.invoices.count} докум. · ${vatOpen ? 'скрий' : 'подробно'}` : 'за месеца'}</div>
        </button>
      </div>

      {/* ДДС справка за календарния месец */}
      {vatOpen && vat && (
        <div className="bg-white border border-gray-200 rounded-xl p-4 mb-5 shadow-sm">
          <div className="flex flex-wrap items-baseline justify-between gap-2 mb-3">
            <h3 className="font-bold text-gray-800">🧾 ДДС за {monthLabel(vat.month)}</h3>
            <span className="text-xs text-gray-500">по дата на данъчното събитие (или издаване) — затова може да се различава от таблицата долу, която е по наемен месец</span>
          </div>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-3">
            <div className="rounded-lg border border-gray-200 p-3">
              <div className="text-xs text-gray-500 uppercase font-semibold">Данъчна основа</div>
              <div className="text-lg font-bold text-gray-800">{fmtMoney(vat.invoices.base)} €</div>
              <div className="text-xs text-gray-400">{vat.invoices.count} фактури</div>
            </div>
            <div className="rounded-lg border border-gray-200 p-3">
              <div className="text-xs text-gray-500 uppercase font-semibold">Начислен ДДС</div>
              <div className="text-lg font-bold text-gray-800">{fmtMoney(vat.invoices.vat)} €</div>
            </div>
            <div className="rounded-lg border border-purple-200 bg-purple-50 p-3">
              <div className="text-xs text-gray-500 uppercase font-semibold">ДДС по КИ</div>
              <div className="text-lg font-bold text-purple-700">−{fmtMoney(vat.credit_notes.vat)} €</div>
              <div className="text-xs text-gray-400">{vat.credit_notes.count} бр.</div>
            </div>
            <div className="rounded-lg border-2 border-green-300 bg-green-50 p-3">
              <div className="text-xs text-gray-600 uppercase font-semibold">ДДС по издадените</div>
              <div className="text-2xl font-bold text-green-800">{fmtMoney(vat.vat_due)} €</div>
              <div className="text-[11px] text-gray-500">от него се приспада ДДС по покупките</div>
            </div>
          </div>
          <div className="flex flex-wrap gap-4 text-xs text-gray-600 mb-3">
            {Object.entries(vat.by_product).map(([k, v]) => (
              <span key={k} className="rounded-lg bg-gray-50 border border-gray-200 px-2 py-1">
                {k}: <strong>{fmtMoney(v.total)} €</strong> (ДДС {fmtMoney(v.vat)} €, {v.count} бр.)
              </span>
            ))}
            {Object.entries(vat.by_rate).filter(([r]) => r !== '20').map(([r, v]) => (
              <span key={'r' + r} className="rounded-lg bg-amber-50 border border-amber-200 px-2 py-1">
                ставка {r}%: основа <strong>{fmtMoney(v.base)} €</strong>
              </span>
            ))}
          </div>
          {vat.rows?.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-gray-50 text-gray-600">
                  <tr>
                    <th className="px-2 py-1 text-left">№</th>
                    <th className="px-2 py-1 text-left">Дата</th>
                    <th className="px-2 py-1 text-left">Към кого</th>
                    <th className="px-2 py-1 text-left">Имот / услуга</th>
                    <th className="px-2 py-1 text-right">Основа</th>
                    <th className="px-2 py-1 text-right">ДДС</th>
                    <th className="px-2 py-1 text-right">Общо</th>
                    <th className="px-2 py-1"></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {vat.rows.map(r => (
                    <tr key={r.id} className={r.type === 'credit_note' ? 'bg-purple-50' : ''}>
                      <td className="px-2 py-1 font-mono">{r.invoice_number}{r.type === 'credit_note' ? ' (КИ)' : ''}</td>
                      <td className="px-2 py-1 whitespace-nowrap">{fmtDate(r.doc_date)}</td>
                      <td className="px-2 py-1">{r.recipient_name || r.tenant_name || '—'}</td>
                      <td className="px-2 py-1">{r.property_address || '—'}<span className="text-gray-400"> · {r.product}</span></td>
                      <td className="px-2 py-1 text-right">{r.type === 'credit_note' ? '−' : ''}{fmtMoney(r.amount)}</td>
                      <td className="px-2 py-1 text-right">{r.type === 'credit_note' ? '−' : ''}{fmtMoney(r.vat_amount)}</td>
                      <td className="px-2 py-1 text-right font-medium">{r.type === 'credit_note' ? '−' : ''}{fmtMoney(r.total)}</td>
                      <td className="px-2 py-1 text-right">
                        <a href={authUrl(`${API}/api/invoices/${r.id}/pdf`)} target="_blank" rel="noreferrer" title="Отвори фактурата">📄</a>
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot className="bg-gray-50 font-semibold text-gray-800">
                  <tr>
                    <td className="px-2 py-1" colSpan={4}>Общо за {monthLabel(vat.month)}</td>
                    <td className="px-2 py-1 text-right">{fmtMoney(vat.invoices.base - vat.credit_notes.base)}</td>
                    <td className="px-2 py-1 text-right">{fmtMoney(vat.vat_due)}</td>
                    <td className="px-2 py-1 text-right">{fmtMoney(vat.invoices.total - vat.credit_notes.total)}</td>
                    <td></td>
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Депозити по действащи договори без издадена фактура */}
      {depositPending.length > 0 && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 mb-4 flex flex-wrap gap-2 items-center">
          <span className="text-sm text-amber-900 font-medium">🔐 Депозит без фактура:</span>
          {/* При разсрочен депозит (Чл.13) един договор дава по един бутон на
              вноска — със своята сума и месец, иначе трите са неразличими. */}
          {depositPending.map(c => (
            <button key={`${c.contract_id}_${c.deposit_part || 0}`} onClick={() => openDeposit(c)}
              className="text-xs px-3 py-1 bg-white border border-amber-300 text-amber-900 hover:bg-amber-100 rounded-lg">
              + {c.address} · {fmtMoney(c.amount ?? c.deposit)} €
              {c.deposit_part ? <span className="text-amber-700"> · {c.part_label}</span> : null}
            </button>
          ))}
        </div>
      )}

      {/* Generate buttons for enabled properties without invoice */}
      {useMonthFilter && enabledProps.filter(p => !invoiceMap[`${p.id}_${filterMonth}`]).length > 0 && (
        <div className="bg-yellow-50 border border-yellow-200 rounded-xl p-3 mb-4 flex flex-wrap gap-2 items-center">
          <span className="text-sm text-yellow-800 font-medium">Без фактура за {monthLabel(filterMonth)}:</span>
          {enabledProps.filter(p => !invoiceMap[`${p.id}_${filterMonth}`]).map(prop => (
            <button key={prop.id} onClick={() => generate(prop)} disabled={generating === prop.id}
              className="text-xs px-3 py-1 bg-white border border-yellow-300 text-yellow-800 hover:bg-yellow-100 rounded-lg disabled:opacity-50">
              {generating === prop.id ? '...' : `+ ${prop['адрес']}`}
            </button>
          ))}
        </div>
      )}

      {/* Invoices table */}
      {loading ? (
        <div className="flex justify-center py-12 text-gray-400">Зарежда...</div>
      ) : invoices.length === 0 ? (
        <div className="bg-gray-50 rounded-xl border border-gray-200 p-10 text-center text-gray-400">
          <div className="text-4xl mb-2">🧾</div>
          <div>Няма фактури по зададените критерии.</div>
        </div>
      ) : (<>
        {/* Телефон (под 900px): карти — сумата и статусът отгоре, „Платена“ и
            „В брой“ под палеца; редките действия са зад „⋯“, а изпращането по
            имейл пита преди да тръгне (случайно докосване при скрол). */}
        <div className="space-y-2 min-[900px]:hidden">
          {shownInvoices.map(inv => {
            const prop = properties.find(p => p.id === inv.property_id)
            const isCN = inv.type === 'credit_note'
            const canPay = !isCN && !inv.paid_at && role !== 'broker'
            const btn = 'inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3 rounded-lg text-sm font-medium border whitespace-nowrap disabled:opacity-50'
            const more = cardMore === inv.id
            return (
              <div key={inv.id} className="bg-white rounded-xl shadow-sm border border-gray-100 p-3.5">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="font-mono text-xs font-bold text-blue-700">{inv.invoice_number}</span>
                      {isCN
                        ? <span className="bg-purple-100 text-purple-700 text-[11px] font-semibold px-2 py-0.5 rounded-full">КИ</span>
                        : <span className="bg-blue-100 text-blue-700 text-[11px] font-semibold px-2 py-0.5 rounded-full">Фактура</span>}
                      {inv.product === 'интернет' && <span className="bg-teal-100 text-teal-700 text-[11px] font-semibold px-2 py-0.5 rounded-full">🌐 Интернет</span>}
                      {inv.product === 'депозит' && <span className="bg-amber-100 text-amber-700 text-[11px] font-semibold px-2 py-0.5 rounded-full">🔐 Депозит</span>}
                    </div>
                    <div className="font-semibold text-gray-800 mt-1 break-words">{inv.recipient_name || inv.tenant_name}</div>
                    <div className="text-sm text-gray-500 break-words">
                      {prop?.['адрес'] || `#${inv.property_id}`} · {monthLabel(inv.month)}
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <div className={`font-bold whitespace-nowrap tabular-nums ${isCN ? 'text-purple-700' : 'text-gray-900'}`}>
                      {isCN ? '-' : ''}{fmtMoney(inv.total)} €
                    </div>
                    <div className="text-[11px] text-gray-400">{fmtDate(inv.issued_at)}</div>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2 mt-2 text-xs">
                  {isCN ? <span className="text-gray-400">кредитно известие</span>
                    : inv.paid_at
                      ? <span className="text-green-700">✓ платена {fmtDate(inv.paid_at)} · {inv.bank_tx_id ? 'банков превод' : inv.manual_payment_id ? (inv.payment_method === 'cash' ? 'в брой (Наематели)' : 'Наематели') : (PAY_LABEL[inv.payment_method] || inv.payment_method || '')}</span>
                      : <span className="text-amber-700 font-medium">⏳ неплатена</span>}
                  {inv.sent_at
                    ? <span className="text-green-600 whitespace-nowrap">✉ изпратена {fmtDate(inv.sent_at)}</span>
                    : <span className="text-gray-400 whitespace-nowrap">неизпратена</span>}
                </div>

                <div className="flex flex-wrap gap-2 mt-3 pt-3 border-t border-gray-100">
                  {canPay && (
                    <button onClick={() => markPaid(inv, 'bank')} className={`${btn} flex-1 bg-green-50 border-green-300 text-green-700`}>
                      ✓ Платена
                    </button>
                  )}
                  {canPay && (
                    <button onClick={() => markPaid(inv, 'cash')} className={`${btn} bg-white border-green-300 text-green-700`}>
                      💵 В брой
                    </button>
                  )}
                  <a href={authUrl(`${API}/api/invoices/${inv.id}/pdf`)} target="_blank" rel="noreferrer"
                    className={`${btn} bg-white border-gray-200 text-gray-700`} title="Отвори PDF" aria-label="Отвори PDF">
                    📄
                  </a>
                  {prop?.email && (
                    <button disabled={sending === inv.id} title="Изпрати по имейл" aria-label="Изпрати по имейл"
                      onClick={() => { if (window.confirm(`Да изпратя ${isCN ? 'кредитно известие' : 'фактура'} ${inv.invoice_number} на ${prop.email}?`)) sendInvoice(inv) }}
                      className={`${btn} bg-orange-50 border-orange-200 text-orange-700`}>
                      {sending === inv.id ? '...' : '📧'}
                    </button>
                  )}
                  <button onClick={() => setCardMore(more ? null : inv.id)} aria-expanded={more} aria-label="Още действия"
                    className={`${btn} ${more ? 'bg-gray-100' : 'bg-white'} border-gray-200 text-gray-600 ml-auto`}>
                    ⋯
                  </button>
                </div>

                {more && (
                  <div className="grid grid-cols-2 gap-2 mt-2">
                    <button onClick={() => { setCardMore(null); openEdit(inv) }} className={`${btn} bg-blue-50 border-blue-200 text-blue-700`}>✏️ Редактирай</button>
                    {!isCN && (
                      <button onClick={() => { setCardMore(null); setCnModal(inv); setCnForm({ reason: '', notes: '' }) }}
                        className={`${btn} bg-purple-50 border-purple-200 text-purple-700`}>КИ</button>
                    )}
                    {kontrolisiEmail && (
                      <button disabled={sendingKontrolisi === inv.id}
                        onClick={() => { if (window.confirm(`Да изпратя ${inv.invoice_number} към Kontrolisi?`)) sendKontrolisi(inv) }}
                        className={`${btn} bg-green-50 border-green-200 text-green-700`}>
                        {sendingKontrolisi === inv.id ? '...' : '📊 Kontrolisi'}
                      </button>
                    )}
                    {!isCN && inv.paid_at && inv.payment_method !== 'stripe' && !inv.bank_tx_id && !inv.manual_payment_id && role !== 'broker' && (
                      <button onClick={() => unmarkPaid(inv)} className={`${btn} bg-gray-50 border-gray-200 text-gray-600`}>✗ Неплатена</button>
                    )}
                    {!isCN && inv.paid_at && inv.payment_method === 'stripe' && role !== 'broker' && (
                      <button onClick={() => refundInvoice(inv)} className={`${btn} bg-orange-50 border-orange-200 text-orange-700`}>↩️ Refund</button>
                    )}
                    {role !== 'broker' && (
                      <button onClick={() => deleteInvoice(inv)} className={`${btn} bg-red-50 border-red-200 text-red-600`}>🗑️ Изтрий</button>
                    )}
                  </div>
                )}
              </div>
            )
          })}
        </div>

        <div className="bg-white rounded-xl shadow overflow-hidden max-[899px]:hidden">
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-gray-200 text-sm">
              <thead className="bg-gray-50">
                <tr>
                  {[
                    ['invoice_number', '№'],
                    ['', 'Тип'],
                    ['issued_at', 'Дата'],
                    ['recipient_name', 'Получател'],
                    ['', 'Имот / Месец'],
                    ['total', 'Данъчна осн.'],
                    ['total', 'ДДС'],
                    ['total', 'Общо'],
                    ['', 'Платена'],
                    ['', 'Изпратена'],
                    ['', 'Действия'],
                  ].map(([col, label], idx) => (
                    <th key={idx}
                      onClick={col ? () => toggleSort(col) : undefined}
                      className={`px-3 py-3 text-left text-xs font-semibold text-gray-500 uppercase whitespace-nowrap ${col ? 'cursor-pointer hover:text-gray-700' : ''}`}>
                      {label}{col && <SortIcon col={col} />}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {shownInvoices.map((inv, i) => {
                  const prop = properties.find(p => p.id === inv.property_id)
                  const isCN = inv.type === 'credit_note'
                  const sign = isCN ? -1 : 1
                  return (
                    <tr key={inv.id} className={`${i % 2 === 0 ? 'bg-white' : 'bg-gray-50'} hover:bg-blue-50/30`}>
                      <td className="px-3 py-2 font-mono text-xs font-bold text-blue-700 whitespace-nowrap">
                        {inv.invoice_number}
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap">
                        {isCN
                          ? <span className="inline-block bg-purple-100 text-purple-700 text-xs font-semibold px-2 py-0.5 rounded-full">КИ</span>
                          : <span className="inline-block bg-blue-100 text-blue-700 text-xs font-semibold px-2 py-0.5 rounded-full">Фактура</span>
                        }
                        {inv.product === 'интернет' &&
                          <span className="inline-block ml-1 bg-teal-100 text-teal-700 text-xs font-semibold px-2 py-0.5 rounded-full">🌐 Интернет</span>}
                        {inv.product === 'депозит' &&
                          <span className="inline-block ml-1 bg-amber-100 text-amber-700 text-xs font-semibold px-2 py-0.5 rounded-full">🔐 Депозит</span>}
                      </td>
                      <td className="px-3 py-2 text-xs text-gray-600 whitespace-nowrap">{fmtDate(inv.issued_at)}</td>
                      <td className="px-3 py-2 text-xs text-gray-800 max-w-[130px] truncate" title={inv.recipient_name}>
                        {inv.recipient_name || inv.tenant_name}
                        {inv.recipient_eik && <div className="text-gray-400">ЕИК: {inv.recipient_eik}</div>}
                      </td>
                      <td className="px-3 py-2 text-xs text-gray-600">
                        <div className="truncate max-w-[120px]">{prop?.['адрес'] || `#${inv.property_id}`}</div>
                        <div className="text-gray-400">{monthLabel(inv.month)}</div>
                        {isCN && <div className="text-purple-600 text-xs">към фактура</div>}
                      </td>
                      <td className="px-3 py-2 text-right text-xs font-medium text-gray-700 whitespace-nowrap">
                        {fmtMoney(sign * inv.amount)} €
                      </td>
                      <td className="px-3 py-2 text-right text-xs text-gray-500 whitespace-nowrap">
                        {fmtMoney(sign * inv.vat_amount)} €
                      </td>
                      <td className="px-3 py-2 text-right text-xs font-bold whitespace-nowrap">
                        <span className={isCN ? 'text-purple-700' : 'text-gray-900'}>
                          {isCN ? '-' : ''}{fmtMoney(inv.total)} €
                        </span>
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap text-xs">
                        {isCN ? <span className="text-gray-300">—</span>
                          : inv.paid_at
                            ? <span className="text-green-700" title={inv.bank_tx_id ? 'по банков превод (импорт)' : inv.manual_payment_id ? 'отбелязано в Наематели' : (PAY_LABEL[inv.payment_method] || inv.payment_method || '')}>✓ {fmtDate(inv.paid_at)}<span className="block text-[10px] text-gray-500">{inv.bank_tx_id ? 'банков превод' : inv.manual_payment_id ? (inv.payment_method === 'cash' ? 'в брой (Наематели)' : 'Наематели') : (PAY_LABEL[inv.payment_method] || inv.payment_method || '')}</span></span>
                            : <span className="text-amber-700 font-medium">⏳ не</span>
                        }
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap text-xs">
                        {inv.sent_at
                          ? <span className="text-green-600">✅ {fmtDate(inv.sent_at)}</span>
                          : <span className="text-gray-300">—</span>
                        }
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap">
                        <div className="flex gap-1">
                          <a href={authUrl(`${API}/api/invoices/${inv.id}/pdf`)} target="_blank" rel="noreferrer"
                            className="px-2 py-1 text-xs bg-gray-100 hover:bg-gray-200 text-gray-700 rounded" title="Отвори PDF">
                            📄
                          </a>
                          {prop?.email && (
                            <button onClick={() => sendInvoice(inv)} disabled={sending === inv.id}
                              className="px-2 py-1 text-xs bg-orange-50 border border-orange-200 text-orange-700 hover:bg-orange-100 rounded disabled:opacity-50" title="Изпрати по имейл">
                              {sending === inv.id ? '...' : '📧'}
                            </button>
                          )}
                          <button onClick={() => openEdit(inv)}
                            className="px-2 py-1 text-xs bg-blue-50 border border-blue-200 text-blue-700 hover:bg-blue-100 rounded" title="Редактирай">
                            ✏️
                          </button>
                          {kontrolisiEmail && (
                            <button onClick={() => sendKontrolisi(inv)} disabled={sendingKontrolisi === inv.id}
                              className="px-2 py-1 text-xs bg-green-50 border border-green-200 text-green-700 hover:bg-green-100 rounded disabled:opacity-50" title="Изпрати към Kontrolisi">
                              {sendingKontrolisi === inv.id ? '...' : '📊'}
                            </button>
                          )}
                          {!isCN && (
                            <button onClick={() => { setCnModal(inv); setCnForm({ reason: '', notes: '' }) }}
                              className="px-2 py-1 text-xs bg-purple-50 border border-purple-200 text-purple-700 hover:bg-purple-100 rounded" title="Издай кредитно известие">
                              КИ
                            </button>
                          )}
                          {!isCN && !inv.paid_at && role !== 'broker' && (
                            <button onClick={() => markPaid(inv, 'bank')}
                              className="px-2 py-1 text-xs bg-green-50 border border-green-200 text-green-700 hover:bg-green-100 rounded" title="Маркирай като платена по банков път (в брой — с десен бутон)"
                              onContextMenu={e => { e.preventDefault(); markPaid(inv, 'cash') }}>
                              ✓ Платена
                            </button>
                          )}
                          {!isCN && inv.paid_at && inv.payment_method !== 'stripe' && !inv.bank_tx_id && !inv.manual_payment_id && role !== 'broker' && (
                            <button onClick={() => unmarkPaid(inv)}
                              className="px-2 py-1 text-xs bg-gray-50 border border-gray-200 text-gray-600 hover:bg-gray-100 rounded" title="Върни в неплатени (ръчно маркирана)">
                              ✗
                            </button>
                          )}
                          {!isCN && inv.paid_at && inv.payment_method === 'stripe' && role !== 'broker' && (
                            <button onClick={() => refundInvoice(inv)}
                              className="px-2 py-1 text-xs bg-orange-50 border border-orange-200 text-orange-700 hover:bg-orange-100 rounded" title="Refund на Stripe плащане + КИ">
                              ↩️
                            </button>
                          )}
                          {role !== 'broker' && (
                            <button onClick={() => deleteInvoice(inv)}
                              className="px-2 py-1 text-xs bg-red-50 border border-red-200 text-red-600 hover:bg-red-100 rounded" title="Изтрий">
                              🗑️
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </div>
      </>)}

      {/* Recipient modal */}
      {recipientModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl shadow-2xl w-full max-w-sm max-h-[90vh] flex flex-col">
            <div className="px-6 py-4 border-b shrink-0">
              <h3 className="font-bold text-gray-900">Данни на получателя</h3>
              <p className="text-sm text-gray-500">{recipientModal['адрес']} · {recipientModal['наемател']}</p>
            </div>
            <div className="px-6 py-4 space-y-3 overflow-y-auto">
              {[
                { key: 'name',    label: 'Получател (фирма или физическо лице)', ph: recipientModal['наемател'] },
                { key: 'address', label: 'Адрес',                               ph: 'гр. София, ул. ...' },
                { key: 'eik',     label: 'ЕИК / ЕГН',                           ph: 'по желание' },
                { key: 'mol',     label: 'МОЛ',                                  ph: 'по желание' },
              ].map(({ key, label, ph }) => (
                <div key={key}>
                  <label className="block text-xs font-medium text-gray-700 mb-1">{label}</label>
                  <input type="text" value={recipientForm[key]}
                    onChange={e => setRecipientForm(f => ({ ...f, [key]: e.target.value }))}
                    placeholder={ph}
                    className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
                </div>
              ))}
            </div>
            <div className="px-6 py-4 border-t flex justify-end gap-2 shrink-0">
              <button onClick={() => setRecipientModal(null)} className="px-4 py-2 text-sm text-gray-700 bg-gray-100 hover:bg-gray-200 rounded-lg">Отказ</button>
              <button onClick={saveRecipient} className="px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg">Запази</button>
            </div>
          </div>
        </div>
      )}

      {/* Deposit invoice modal */}
      {depositModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl shadow-2xl w-full max-w-sm">
            <div className="px-6 py-4 border-b">
              <h3 className="font-bold text-gray-900">Фактура за гаранционен депозит</h3>
              <p className="text-sm text-gray-500">
                {depositModal.address} · {depositModal.tenant_name}
                {depositModal.contract_number ? ` · договор ${depositModal.contract_number}` : ''}
              </p>
            </div>
            <div className="px-6 py-4 space-y-4">
              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">Сума (EUR)</label>
                <input type="number" step="0.01" value={depositForm.amount}
                  onChange={e => setDepositForm(f => ({ ...f, amount: e.target.value }))}
                  className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
              </div>
              <label className="flex items-start gap-2 cursor-pointer">
                <input type="checkbox" checked={depositForm.withVat}
                  onChange={e => setDepositForm(f => ({ ...f, withVat: e.target.checked }))}
                  className="mt-0.5" />
                <span className="text-sm text-gray-700">
                  Начисли ДДС
                  <span className="block text-xs text-gray-500 mt-0.5">
                    Депозитът се връща по договора, а връщаемите гаранции не са данъчна
                    основа (чл.26 ал.5 ЗДДС). Начислиш ли ДДС, при връщането на депозита
                    ще е нужно кредитно известие, за да си го възстановиш.
                  </span>
                </span>
              </label>
            </div>
            <div className="px-6 py-4 border-t flex justify-end gap-2">
              <button onClick={() => setDepositModal(null)} className="px-4 py-2 text-sm text-gray-700 bg-gray-100 hover:bg-gray-200 rounded-lg">Отказ</button>
              <button onClick={createDepositInvoice}
                disabled={generating === 'dep-' + depositModal.contract_id || !(Number(depositForm.amount) > 0)}
                className="px-4 py-2 text-sm font-medium text-white bg-amber-600 hover:bg-amber-700 rounded-lg disabled:opacity-50">
                {generating === 'dep-' + depositModal.contract_id ? '...' : 'Издай фактура'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Credit note modal */}
      {cnModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl shadow-2xl w-full max-w-sm">
            <div className="px-6 py-4 border-b">
              <h3 className="font-bold text-gray-900">Кредитно известие</h3>
              <p className="text-sm text-gray-500">към фактура № {cnModal.invoice_number} · {fmtMoney(cnModal.total)} €</p>
            </div>
            <div className="px-6 py-4 space-y-3">
              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">Основание *</label>
                <input type="text" value={cnForm.reason}
                  onChange={e => setCnForm(f => ({ ...f, reason: e.target.value }))}
                  placeholder="напр. Грешно начислена сума, Прекратен договор..."
                  className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-purple-500" />
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">Бележки</label>
                <input type="text" value={cnForm.notes}
                  onChange={e => setCnForm(f => ({ ...f, notes: e.target.value }))}
                  className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-purple-500" />
              </div>
              <div className="bg-purple-50 border border-purple-200 rounded-lg p-3 text-xs text-purple-700">
                Кредитното известие ще анулира изцяло фактура № {cnModal.invoice_number} за сумата от {fmtMoney(cnModal.total)} €
              </div>
            </div>
            <div className="px-6 py-4 border-t flex justify-end gap-2">
              <button onClick={() => setCnModal(null)} className="px-4 py-2 text-sm text-gray-700 bg-gray-100 hover:bg-gray-200 rounded-lg">Отказ</button>
              <button onClick={createCreditNote} disabled={!cnForm.reason.trim()}
                className="px-4 py-2 text-sm font-medium text-white bg-purple-600 hover:bg-purple-700 disabled:opacity-40 rounded-lg">
                Издай КИ
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Edit Invoice Modal */}
      {editModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl shadow-2xl w-full max-w-md max-h-[90vh] flex flex-col">
            <div className="px-6 py-4 border-b border-gray-200 shrink-0">
              <h3 className="font-bold text-gray-900">✏️ Редактирай фактура {editModal.invoice_number}</h3>
            </div>
            <div className="px-6 py-4 space-y-3 overflow-y-auto">
              <div>
                <label className="block text-xs font-medium text-gray-600 mb-1">Номер на фактурата</label>
                <input type="text" value={editForm.invoice_number}
                  onChange={e => setEditForm(f => ({ ...f, invoice_number: e.target.value }))}
                  className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-blue-500" />
                <p className="text-xs text-gray-400 mt-1">Промяната ще регенерира PDF-а. Не може да съвпада със съществуващ номер.</p>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-gray-600 mb-1">Сума с ДДС (EUR)</label>
                  <input type="number" value={editForm.total} min="0" step="0.01"
                    onChange={e => setEditForm(f => ({ ...f, total: e.target.value }))}
                    className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-600 mb-1">ДДС %</label>
                  <select value={editForm.vat_rate} onChange={e => setEditForm(f => ({ ...f, vat_rate: e.target.value }))}
                    className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
                    <option value="0">0% (освободена)</option>
                    <option value="20">20%</option>
                  </select>
                </div>
              </div>
              {[['recipient_name','Получател (фирма/лице)'],['recipient_address','Адрес на получателя'],['recipient_eik','ЕИК/ЕГН'],['recipient_mol','МОЛ'],['payment_type','Начин на плащане'],['notes','Бележки']].map(([k,l]) => (
                <div key={k}>
                  <label className="block text-xs font-medium text-gray-600 mb-1">{l}</label>
                  <input type="text" value={editForm[k]} onChange={e => setEditForm(f => ({ ...f, [k]: e.target.value }))}
                    className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
                </div>
              ))}
              <div className="bg-blue-50 border border-blue-200 rounded-lg p-3 text-xs text-blue-700">
                {(() => {
                  const total = Number(editForm.total) || 0
                  const rate  = Number(editForm.vat_rate) || 0
                  const base  = rate > 0 ? total / (1 + rate/100) : total
                  const vat   = total - base
                  return <>Данъчна основа: <strong>{fmtMoney(base)} €</strong> · ДДС: <strong>{fmtMoney(vat)} €</strong> · Общо: <strong>{fmtMoney(total)} €</strong></>
                })()}
              </div>
            </div>
            <div className="px-6 py-4 border-t flex justify-end gap-2 shrink-0">
              <button onClick={() => setEditModal(null)} className="px-4 py-2 text-sm text-gray-700 bg-gray-100 hover:bg-gray-200 rounded-lg">Отказ</button>
              <button onClick={saveEdit} className="px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg">
                💾 Запази и регенерирай PDF
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
