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

  const valid = from && to && from <= to
  const qs = `from=${from}&to=${to}`

  useEffect(() => {
    if (!valid) return
    let alive = true
    setLoading(true); setError('')
    Promise.all([
      apiFetch(`${API}/api/accounting/bank?${qs}`).then(r => r.json()),
      apiFetch(`${API}/api/accounting/expenses?${qs}`).then(r => r.json()),
    ]).then(([b, e]) => {
      if (!alive) return
      if (b?.error || e?.error) setError(b?.error || e?.error)
      setBank(b?.error ? null : b)
      setExpenses(e?.error ? null : e)
    }).catch(err => alive && setError(err.message))
      .finally(() => alive && setLoading(false))
    return () => { alive = false }
  }, [API, qs, valid])

  const needle = q.trim().toLowerCase()
  const match = (...vals) => !needle || vals.some(v => String(v || '').toLowerCase().includes(needle))
  const bankRows = (bank?.rows || []).filter(r => match(r.counterparty, r.reason, r.category, r.property, r.amount))
  const expRows = (expenses?.rows || []).filter(r => match(r.supplier, r.number, r.eik, r.category, r.property, r.total))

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
    </div>
  )
}
