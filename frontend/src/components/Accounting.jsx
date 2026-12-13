import React, { useEffect, useMemo, useState } from 'react'
import { apiFetch, authUrl } from '../api'

// Счетоводство — преглед и експорт за счетоводителя (и за админа).
// Само четене: движенията по ФИРМЕНИТЕ сметки, фирмените разходни фактури и
// експортът на издадените фактури. Данните идват от /api/accounting/*.

const pad = n => String(n).padStart(2, '0')
const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const dmy = s => s ? `${s.slice(8, 10)}.${s.slice(5, 7)}.${s.slice(0, 4)}` : '—'
const money = (n, cur) => {
  if (n == null || n === '' || isNaN(n)) return '—'
  const [i, f] = Math.abs(Number(n)).toFixed(2).split('.')
  return `${Number(n) < 0 ? '−' : ''}${i.replace(/\B(?=(\d{3})+(?!\d))/g, ' ')},${f}${cur ? ' ' + cur : ''}`
}
const maskIban = i => i ? `${i.slice(0, 4)}…${i.slice(-4)}` : ''

function presets() {
  const now = new Date()
  const y = now.getFullYear(), m = now.getMonth()
  return [
    { id: 'this',  label: 'Този месец',     from: ymd(new Date(y, m, 1)),     to: ymd(new Date(y, m + 1, 0)) },
    { id: 'prev',  label: 'Миналия месец',  from: ymd(new Date(y, m - 1, 1)), to: ymd(new Date(y, m, 0)) },
    { id: 'year',  label: 'Тази година',    from: `${y}-01-01`,               to: `${y}-12-31` },
    { id: 'lastY', label: 'Миналата година', from: `${y - 1}-01-01`,          to: `${y - 1}-12-31` },
  ]
}

export default function Accounting({ API, onNavigate }) {
  const P = useMemo(presets, [])
  const [from, setFrom] = useState(P[0].from)
  const [to, setTo] = useState(P[0].to)
  const [section, setSection] = useState('bank')
  const [bank, setBank] = useState(null)
  const [expenses, setExpenses] = useState(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [q, setQ] = useState('')
  const [stripe, setStripe] = useState(null)
  const [syncing, setSyncing] = useState(false)
  const [reload, setReload] = useState(0)
  const [payoutFilter, setPayoutFilter] = useState('')

  const valid = from && to && from <= to
  const qs = `from=${from}&to=${to}`

  useEffect(() => {
    if (!valid) return
    let alive = true
    setLoading(true); setError('')
    Promise.all([
      apiFetch(`${API}/api/accounting/bank?${qs}`).then(r => r.json()),
      apiFetch(`${API}/api/accounting/expenses?${qs}`).then(r => r.json()),
      apiFetch(`${API}/api/accounting/stripe?${qs}`).then(r => r.json()).catch(() => null),
    ]).then(([b, e, s]) => {
      if (!alive) return
      setStripe(s && !s.error ? s : null)
      if (b?.error || e?.error) setError(b?.error || e?.error)
      setBank(b?.error ? null : b)
      setExpenses(e?.error ? null : e)
    }).catch(err => alive && setError(err.message))
      .finally(() => alive && setLoading(false))
    return () => { alive = false }
  }, [API, qs, valid, reload])

  const syncStripe = () => {
    setSyncing(true); setError('')
    apiFetch(`${API}/api/accounting/stripe/sync`, { method: 'POST' })
      .then(r => r.json())
      .then(d => { if (d?.error) setError('Stripe: ' + d.error); setReload(n => n + 1) })
      .catch(err => setError(err.message))
      .finally(() => setSyncing(false))
  }

  const needle = q.trim().toLowerCase()
  const match = (...vals) => !needle || vals.some(v => String(v || '').toLowerCase().includes(needle))
  const bankRows = (bank?.rows || []).filter(r => match(r.counterparty, r.reason, r.category, r.property, r.amount))
  const expRows = (expenses?.rows || []).filter(r => match(r.supplier, r.number, r.eik, r.category, r.property, r.total))
  const stripeRows = (stripe?.payments || []).filter(r => (!payoutFilter || r.payout_id === payoutFilter)
    && match(r.what, r.invoice_number, r.recipient, r.property, r.email, r.gross, r.description))

  const expTotals = useMemo(() => {
    const t = {}
    for (const r of expRows) {
      const c = r.currency || '—'
      t[c] = t[c] || { net: 0, vat: 0, total: 0, unpaid: 0 }
      t[c].net += Number(r.net) || 0
      t[c].vat += Number(r.vat) || 0
      t[c].total += Number(r.total) || 0
      if (!r.paid) t[c].unpaid += Number(r.total) || 0
    }
    return t
  }, [expRows])

  const download = (path) => window.open(authUrl(`${API}${path}?${qs}`))

  const btn = 'px-3 py-1.5 rounded-lg text-sm font-medium border transition-colors'
  const tabBtn = (id, label, n) => (
    <button key={id} onClick={() => setSection(id)}
      className={`${btn} ${section === id ? 'bg-blue-600 text-white border-blue-600' : 'bg-white text-gray-700 border-gray-300 hover:bg-gray-50'}`}>
      {label}{n != null && <span className="ml-1.5 opacity-70">{n}</span>}
    </button>
  )

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-xl font-bold text-gray-800">🧮 Счетоводство</h2>
        <p className="text-sm text-gray-500">Само фирмените сметки и фирмените разходи. Всичко тук е за преглед и експорт — нищо не се променя.</p>
      </div>

      {/* Период */}
      <div className="bg-white rounded-xl shadow border border-gray-100 p-4 flex flex-wrap items-end gap-3">
        <div>
          <label className="block text-xs font-medium text-gray-600 mb-1">От</label>
          <input type="date" value={from} onChange={e => setFrom(e.target.value)}
            className="border border-gray-300 rounded-lg px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
        </div>
        <div>
          <label className="block text-xs font-medium text-gray-600 mb-1">До</label>
          <input type="date" value={to} onChange={e => setTo(e.target.value)}
            className="border border-gray-300 rounded-lg px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
        </div>
        <div className="flex flex-wrap gap-2">
          {P.map(p => (
            <button key={p.id} onClick={() => { setFrom(p.from); setTo(p.to) }}
              className={`${btn} ${from === p.from && to === p.to ? 'bg-blue-50 text-blue-700 border-blue-300' : 'bg-white text-gray-600 border-gray-300 hover:bg-gray-50'}`}>
              {p.label}
            </button>
          ))}
        </div>
        {!valid && <span className="text-sm text-red-600">Началото е след края.</span>}
      </div>

      {/* Експорти */}
      <div className="bg-white rounded-xl shadow border border-gray-100 p-4">
        <div className="text-sm font-semibold text-gray-700 mb-2">Експорт за периода (CSV, отваря се в Excel)</div>
        <div className="flex flex-wrap gap-2">
          <button disabled={!valid} onClick={() => download('/api/invoices/export/csv')}
            className={`${btn} bg-white text-gray-700 border-gray-300 hover:bg-gray-50 disabled:opacity-50`}>⬇ Издадени фактури и КИ</button>
          <button disabled={!valid} onClick={() => download('/api/accounting/bank.csv')}
            className={`${btn} bg-white text-gray-700 border-gray-300 hover:bg-gray-50 disabled:opacity-50`}>⬇ Банкови движения</button>
          <button disabled={!valid} onClick={() => download('/api/accounting/expenses.csv')}
            className={`${btn} bg-white text-gray-700 border-gray-300 hover:bg-gray-50 disabled:opacity-50`}>⬇ Разходни фактури</button>
          {stripe?.available && <>
            <button disabled={!valid} onClick={() => download('/api/accounting/stripe.csv')}
              className={`${btn} bg-white text-gray-700 border-gray-300 hover:bg-gray-50 disabled:opacity-50`}>⬇ Stripe плащания</button>
            <button disabled={!valid} onClick={() => download('/api/accounting/stripe-payouts.csv')}
              className={`${btn} bg-white text-gray-700 border-gray-300 hover:bg-gray-50 disabled:opacity-50`}>⬇ Stripe преводи (разбивка)</button>
          </>}
          {onNavigate && (
            <button onClick={() => onNavigate('invoices')}
              className={`${btn} bg-white text-blue-700 border-blue-300 hover:bg-blue-50`}>🧾 Към фактурите (издаване, КИ, ДДС)</button>
          )}
        </div>
      </div>

      {error && <div className="bg-red-50 border border-red-200 text-red-700 rounded-lg px-4 py-2 text-sm">{error}</div>}

      <div className="flex flex-wrap items-center gap-2">
        {tabBtn('bank', '🏦 Банка', bank ? bank.rows.length : null)}
        {tabBtn('expenses', '💸 Разходи', expenses ? expenses.rows.length : null)}
        {stripe?.available && tabBtn('stripe', '💳 Stripe', stripe.payments.length)}
        <input value={q} onChange={e => setQ(e.target.value)} placeholder="Търси контрагент, основание, сума…"
          className="ml-auto min-w-[14rem] border border-gray-300 rounded-lg px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
      </div>

      {loading && <div className="text-sm text-gray-500">Зареждане…</div>}

      {section === 'bank' && bank && (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-3">
            {Object.entries(bank.totals || {}).map(([cur, t]) => (
              <div key={cur} className="bg-white rounded-xl shadow border border-gray-100 px-4 py-3 text-sm">
                <div className="text-xs text-gray-500 mb-1">{cur}</div>
                <div><span className="text-green-700 font-semibold">+{money(t.in)}</span> приходи</div>
                <div><span className="text-red-700 font-semibold">−{money(t.out)}</span> разходи</div>
              </div>
            ))}
            <div className="text-xs text-gray-500 self-end">
              {bank.source === 'accounts'
                ? <>Сметки: {bank.accounts.map(maskIban).join(', ')}</>
                : <>Всички фирмени движения (няма отбелязани фирмени сметки)</>}
            </div>
          </div>
          {bankRows.length === 0
            ? <div className="text-sm text-gray-500 bg-white rounded-xl border border-gray-100 p-4">Няма движения за периода.</div>
            : (
              <div className="bg-white rounded-xl shadow overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-gray-50 text-gray-600 text-xs uppercase">
                    <tr>
                      <th className="text-left px-3 py-2">Дата</th>
                      <th className="text-right px-3 py-2">Сума</th>
                      <th className="text-left px-3 py-2">Контрагент</th>
                      <th className="text-left px-3 py-2">Основание</th>
                      <th className="text-left px-3 py-2">Категория</th>
                      <th className="text-left px-3 py-2">Имот</th>
                    </tr>
                  </thead>
                  <tbody>
                    {bankRows.map(r => (
                      <tr key={r.id} className="border-t border-gray-100 align-top">
                        <td className="px-3 py-1.5 whitespace-nowrap">{dmy(r.date)}</td>
                        <td className={`px-3 py-1.5 text-right whitespace-nowrap font-medium ${r.direction === 'in' ? 'text-green-700' : 'text-red-700'}`}>
                          {r.direction === 'in' ? '+' : '−'}{money(r.amount, r.currency)}
                        </td>
                        <td className="px-3 py-1.5">{r.counterparty}</td>
                        <td className="px-3 py-1.5 text-gray-600 break-words max-w-[28rem]">{r.reason}</td>
                        <td className="px-3 py-1.5 text-gray-600">{r.category}</td>
                        <td className="px-3 py-1.5 text-gray-600">{r.property}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
        </div>
      )}

      {section === 'expenses' && expenses && (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-3">
            {Object.entries(expTotals).map(([cur, t]) => (
              <div key={cur} className="bg-white rounded-xl shadow border border-gray-100 px-4 py-3 text-sm">
                <div className="text-xs text-gray-500 mb-1">{cur}</div>
                <div>Без ДДС <b>{money(t.net)}</b> · ДДС <b>{money(t.vat)}</b></div>
                <div>Общо <b>{money(t.total)}</b>{t.unpaid > 0 && <> · <span className="text-amber-700">неплатени {money(t.unpaid)}</span></>}</div>
              </div>
            ))}
          </div>
          {expRows.length === 0
            ? <div className="text-sm text-gray-500 bg-white rounded-xl border border-gray-100 p-4">Няма разходни фактури за периода.</div>
            : (
              <div className="bg-white rounded-xl shadow overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-gray-50 text-gray-600 text-xs uppercase">
                    <tr>
                      <th className="text-left px-3 py-2">Дата</th>
                      <th className="text-left px-3 py-2">№</th>
                      <th className="text-left px-3 py-2">Доставчик</th>
                      <th className="text-right px-3 py-2">Без ДДС</th>
                      <th className="text-right px-3 py-2">ДДС</th>
                      <th className="text-right px-3 py-2">Общо</th>
                      <th className="text-left px-3 py-2">Категория</th>
                      <th className="text-left px-3 py-2">Имот</th>
                      <th className="text-left px-3 py-2">Платена</th>
                    </tr>
                  </thead>
                  <tbody>
                    {expRows.map(r => (
                      <tr key={r.id} className="border-t border-gray-100 align-top">
                        <td className="px-3 py-1.5 whitespace-nowrap">{r.date ? dmy(r.date) : <span className="text-gray-400">{r.month}</span>}</td>
                        <td className="px-3 py-1.5 whitespace-nowrap">{r.number || '—'}</td>
                        <td className="px-3 py-1.5">{r.supplier}{r.eik && <span className="block text-xs text-gray-400">ЕИК {r.eik}</span>}</td>
                        <td className="px-3 py-1.5 text-right whitespace-nowrap">{money(r.net)}</td>
                        <td className="px-3 py-1.5 text-right whitespace-nowrap">{money(r.vat)}</td>
                        <td className="px-3 py-1.5 text-right whitespace-nowrap font-medium">{money(r.total, r.currency)}</td>
                        <td className="px-3 py-1.5 text-gray-600">{r.category}</td>
                        <td className="px-3 py-1.5 text-gray-600">{r.property}</td>
                        <td className="px-3 py-1.5 whitespace-nowrap">{r.paid ? <span className="text-green-700">✓ {r.paid_date ? dmy(r.paid_date) : ''}</span> : <span className="text-amber-700">не</span>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
        </div>
      )}

      {section === 'stripe' && stripe?.available && (
        <StripeSection stripe={stripe} rows={stripeRows} syncing={syncing} onSync={syncStripe}
          payoutFilter={payoutFilter} setPayoutFilter={setPayoutFilter} />
      )}
    </div>
  )
}

const PAYOUT_STATUS = {
  paid: ['в банката', 'text-green-700'], in_transit: ['на път', 'text-blue-700'], pending: ['чака', 'text-amber-700'],
  failed: ['неуспешен', 'text-red-700'], canceled: ['отказан', 'text-gray-500'],
}
const dmyTime = s => s ? `${dmy(s)} ${s.slice(11, 16)}` : '—'

// Плащанията през Stripe и преводите им към банката. Банката вижда само
// превода (нето); тук се вижда от какви плащания е и колко са таксите.
function StripeSection({ stripe, rows, syncing, onSync, payoutFilter, setPayoutFilter }) {
  const st = stripe.status
  const bal = st?.balance
  const balText = (list) => (list || []).filter(b => b.amount).map(b => money(b.amount, b.currency)).join(' + ') || money(0)
  const totals = {}
  for (const r of rows) {
    const c = r.currency || '—'
    totals[c] = totals[c] || { gross: 0, fee: 0, net: 0 }
    totals[c].gross += Number(r.gross) || 0
    totals[c].fee += Number(r.fee) || 0
    totals[c].net += Number(r.net) || 0
  }
  return (
    <div className="space-y-3">
      <div className="bg-white rounded-xl shadow border border-gray-100 p-4 flex flex-wrap items-center gap-3 text-sm">
        <button onClick={onSync} disabled={syncing || !stripe.configured}
          className="px-3 py-1.5 rounded-lg text-sm font-medium border bg-white text-blue-700 border-blue-300 hover:bg-blue-50 disabled:opacity-50">
          {syncing ? 'Обновявам…' : '↻ Обнови от Stripe'}
        </button>
        {!stripe.configured
          ? <span className="text-amber-700">Stripe не е настроен на сървъра.</span>
          : !st
            ? <span className="text-gray-500">Още не е обновявано — натисни „Обнови от Stripe“.</span>
            : <span className={st.ok ? 'text-gray-600' : 'text-red-700'}>
                {st.ok
                  ? <>Обновено {new Date(st.at).toLocaleString('bg-BG')}</>
                  : <>Последният опит не успя: {st.error}{st.last_ok_at && <> · данните са от {new Date(st.last_ok_at).toLocaleString('bg-BG')}</>}</>}
              </span>}
        {bal && <span className="text-gray-600">· В Stripe: налични <b>{balText(bal.available)}</b>, предстоящи <b>{balText(bal.pending)}</b></span>}
      </div>

      {/* Преводите към банката */}
      <div className="bg-white rounded-xl shadow overflow-x-auto">
        <div className="px-3 pt-3 text-sm font-semibold text-gray-700">Преводи към банката (по дата на пристигане)</div>
        {stripe.payouts.length === 0
          ? <div className="text-sm text-gray-500 p-3">Няма преводи за периода.</div>
          : (
            <table className="w-full text-sm">
              <thead className="bg-gray-50 text-gray-600 text-xs uppercase">
                <tr>
                  <th className="text-left px-3 py-2">Пристига</th>
                  <th className="text-right px-3 py-2">В банката</th>
                  <th className="text-right px-3 py-2">Плащания</th>
                  <th className="text-right px-3 py-2">Бруто</th>
                  <th className="text-right px-3 py-2">Такси</th>
                  <th className="text-left px-3 py-2">Статус</th>
                  <th className="text-left px-3 py-2">Сверено</th>
                </tr>
              </thead>
              <tbody>
                {stripe.payouts.map(p => {
                  const [label, cls] = PAYOUT_STATUS[p.status] || [p.status, 'text-gray-600']
                  const on = payoutFilter === p.id
                  return (
                    <tr key={p.id} onClick={() => setPayoutFilter(on ? '' : p.id)}
                      className={`border-t border-gray-100 cursor-pointer ${on ? 'bg-blue-50' : 'hover:bg-gray-50'}`}
                      title="Покажи плащанията в този превод">
                      <td className="px-3 py-1.5 whitespace-nowrap">{dmy(p.arrival_date)}</td>
                      <td className="px-3 py-1.5 text-right whitespace-nowrap font-semibold">{money(p.amount, p.currency)}</td>
                      <td className="px-3 py-1.5 text-right">{p.automatic ? p.count : '—'}</td>
                      <td className="px-3 py-1.5 text-right whitespace-nowrap">{p.automatic ? money(p.gross) : '—'}</td>
                      <td className="px-3 py-1.5 text-right whitespace-nowrap text-red-700">{p.automatic ? money(p.fee) : '—'}</td>
                      <td className={`px-3 py-1.5 whitespace-nowrap ${cls}`}>{label}</td>
                      <td className="px-3 py-1.5 whitespace-nowrap">
                        {!p.automatic ? <span className="text-gray-500">ръчен превод</span>
                          : p.reconciled ? <span className="text-green-700">✓</span>
                          : <span className="text-amber-700" title={`Нето на плащанията ${money(p.net)}`}>разлика {money(p.amount - p.net)}</span>}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          )}
      </div>

      {/* Плащанията */}
      <div className="flex flex-wrap items-center gap-3">
        {Object.entries(totals).map(([cur, t]) => (
          <div key={cur} className="bg-white rounded-xl shadow border border-gray-100 px-4 py-3 text-sm">
            <div className="text-xs text-gray-500 mb-1">{cur}{payoutFilter ? ' · само избрания превод' : ''}</div>
            <div>Бруто <b>{money(t.gross)}</b> · такси <b className="text-red-700">{money(t.fee)}</b></div>
            <div>Нето <b>{money(t.net)}</b></div>
          </div>
        ))}
        {payoutFilter && (
          <button onClick={() => setPayoutFilter('')}
            className="px-3 py-1.5 rounded-lg text-sm border bg-white text-gray-700 border-gray-300 hover:bg-gray-50">✕ Всички плащания</button>
        )}
      </div>
      {rows.length === 0
        ? <div className="text-sm text-gray-500 bg-white rounded-xl border border-gray-100 p-4">Няма плащания през Stripe за периода.</div>
        : (
          <div className="bg-white rounded-xl shadow overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-gray-50 text-gray-600 text-xs uppercase">
                <tr>
                  <th className="text-left px-3 py-2">Дата</th>
                  <th className="text-left px-3 py-2">Вид</th>
                  <th className="text-left px-3 py-2">Получател / имот</th>
                  <th className="text-left px-3 py-2">Фактура</th>
                  <th className="text-right px-3 py-2">Бруто</th>
                  <th className="text-right px-3 py-2">Такса</th>
                  <th className="text-right px-3 py-2">Нето</th>
                  <th className="text-left px-3 py-2">В банката</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(r => (
                  <tr key={r.id} className="border-t border-gray-100 align-top">
                    <td className="px-3 py-1.5 whitespace-nowrap">{dmyTime(r.date)}</td>
                    <td className="px-3 py-1.5">{r.what}</td>
                    <td className="px-3 py-1.5">
                      {r.recipient || r.email || <span className="text-gray-400">{r.description || '—'}</span>}
                      {r.property && <span className="block text-xs text-gray-400">{r.property}</span>}
                    </td>
                    <td className="px-3 py-1.5 whitespace-nowrap">{r.invoice_number || <span className="text-amber-700" title="Не е свързано с фактура в Скай">без фактура</span>}</td>
                    <td className={`px-3 py-1.5 text-right whitespace-nowrap ${r.gross < 0 ? 'text-red-700' : ''}`}>{money(r.gross, r.currency)}</td>
                    <td className="px-3 py-1.5 text-right whitespace-nowrap text-red-700">{r.fee ? money(r.fee) : '—'}</td>
                    <td className="px-3 py-1.5 text-right whitespace-nowrap font-medium">{money(r.net)}</td>
                    <td className="px-3 py-1.5 whitespace-nowrap">
                      {r.payout_arrival ? dmy(r.payout_arrival) : <span className="text-gray-500">{r.available_on ? `в Stripe (от ${dmy(r.available_on)})` : 'в Stripe'}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
    </div>
  )
}
