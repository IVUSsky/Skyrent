// Събрани пари (в брой) срещу остатъка по предварителните договори
// (Симеоновско 12). Данните: GET /api/personal/savings — виж backend/lib/savingsSummary.js.
// Банките са по последното извлечение, Trading 212 — на живо, а сметките,
// които приложението не вижда (T212 на друго име, Revolut…), се пишат на ръка.

import React, { useState, useEffect, useCallback } from 'react'
import { apiFetch } from '../api'

const API = import.meta.env.VITE_API_URL || ''
const BASE = `${API}/api/personal/savings`
const fmt0 = n => (n || 0).toLocaleString('bg-BG', { minimumFractionDigits: 0, maximumFractionDigits: 0 })
const fmt = n => (n || 0).toLocaleString('bg-BG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const bgDate = d => (d ? String(d).slice(0, 10).split('-').reverse().join('.') : '—')

export default function SavingsCard() {
  const [data, setData] = useState(null)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const [form, setForm] = useState(null) // { id?, име, сума, бележка }

  const load = useCallback(() => {
    apiFetch(BASE).then(r => r.json()).then(j => {
      if (j.error) { setErr(j.error); return }
      setErr(''); setData(j)
    }).catch(e => setErr(e.message))
  }, [])
  useEffect(() => { load() }, [load])

  const send = async (method, path, body) => {
    setBusy(true)
    try {
      const r = await apiFetch(BASE + path, { method, body: body ? JSON.stringify(body) : undefined })
      const j = await r.json().catch(() => ({}))
      if (!r.ok) { setErr(j.error || `Грешка ${r.status}`); return false }
      setErr(''); load(); return true
    } finally { setBusy(false) }
  }

  const toggle = row => row.вид === 'ръчно'
    ? send('PUT', `/items/${row.id}`, { включен: !row.включен })
    : send('POST', '/include', { ключ: row.ключ, включен: !row.включен })

  const save = async () => {
    const body = { име: form.име, сума: form.сума, бележка: form.бележка || '' }
    const ok = form.id ? await send('PUT', `/items/${form.id}`, body) : await send('POST', '/items', body)
    if (ok) setForm(null)
  }

  const remove = row => {
    if (!window.confirm(`Да махна ли „${row.име}“ от списъка?`)) return
    send('DELETE', `/items/${row.id}`)
  }

  if (!data) return err ? <div className="bg-red-50 border border-red-200 text-red-700 rounded-xl p-3 text-sm">Събрани пари: {err}</div> : null

  const g = data.цел
  return (
    <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2 mb-1">
        <div className="text-xs font-bold text-gray-500 uppercase">🏗️ Събрани пари{g ? ` за ${g.име}` : ''}</div>
        <div className="text-xs text-gray-400">в брой; без имоти и метали</div>
      </div>
      <div className="text-3xl font-bold text-emerald-700">{fmt0(data.общо)} EUR</div>

      {g && (
        <div className="mt-2">
          <div className="h-2.5 bg-gray-100 rounded-full overflow-hidden">
            <div className="h-full bg-emerald-500" style={{ width: `${g.покрито_pct || 0}%` }}/>
          </div>
          <div className="flex flex-wrap justify-between gap-x-4 text-sm mt-1.5">
            <span className="text-gray-600">{(g.покрито_pct || 0).toLocaleString('bg-BG')}% от остатъка <b>{fmt0(g.сума)} EUR</b></span>
            <span className="text-gray-600">Остават <b className="text-amber-700">{fmt0(g.остава)} EUR</b> до {bgDate(g.срок)}</span>
          </div>
          {g.остава > 0 && g.месеци > 0 && (
            <div className="text-sm text-gray-600 mt-0.5">
              {g.месеци} мес. → нужни <b>{fmt0(g.нужно_месечно)} EUR/мес.</b>
            </div>
          )}
        </div>
      )}

      <div className="mt-3 divide-y divide-gray-100 border-t border-gray-100">
        {data.редове.map(row => (
          <div key={row.ключ} className={`flex items-center gap-2 py-1.5 text-sm ${row.включен ? '' : 'text-gray-400'}`}>
            <input type="checkbox" checked={row.включен} disabled={busy || row.сума == null}
                   onChange={() => toggle(row)} title={row.включен ? 'Брои се — махни отметката, за да не се брои' : 'Не се брои'}/>
            <div className="flex-1 min-w-0">
              <div className="truncate">{row.име}</div>
              <div className="text-xs text-gray-400 truncate">
                {row.източник} · към {bgDate(row.към_дата)}{row.бележка ? ` · ${row.бележка}` : ''}
              </div>
            </div>
            <div className={`font-medium tabular-nums ${row.включен ? 'text-gray-800' : ''}`}>
              {row.сума == null ? 'няма салдо' : `${fmt(row.сума)}`}
            </div>
            {row.вид === 'ръчно' && (
              <div className="flex gap-1">
                <button className="text-xs text-blue-600 hover:underline" disabled={busy}
                        onClick={() => setForm({ id: row.id, име: row.име, сума: String(row.сума), бележка: row.бележка })}>промени</button>
                <button className="text-xs text-red-500 hover:underline" disabled={busy} onClick={() => remove(row)}>✕</button>
              </div>
            )}
          </div>
        ))}
      </div>

      {form ? (
        <div className="mt-2 flex flex-wrap items-end gap-2 bg-gray-50 rounded-lg p-2">
          <label className="text-xs text-gray-500 flex-1 min-w-[160px]">Сметка
            <input className="block w-full border border-gray-300 rounded px-2 py-1 text-sm" value={form.име}
                   placeholder="напр. Revolut, T212 — Николета" onChange={e => setForm({ ...form, име: e.target.value })}/>
          </label>
          <label className="text-xs text-gray-500 w-32">Салдо днес, EUR
            <input className="block w-full border border-gray-300 rounded px-2 py-1 text-sm" value={form.сума} inputMode="decimal"
                   onChange={e => setForm({ ...form, сума: e.target.value })}/>
          </label>
          <label className="text-xs text-gray-500 flex-1 min-w-[120px]">Бележка
            <input className="block w-full border border-gray-300 rounded px-2 py-1 text-sm" value={form.бележка || ''}
                   onChange={e => setForm({ ...form, бележка: e.target.value })}/>
          </label>
          <button className="bg-emerald-600 text-white text-sm rounded px-3 py-1.5 disabled:opacity-50"
                  disabled={busy || !form.име?.trim() || !String(form.сума).trim()} onClick={save}>Запази</button>
          <button className="text-sm text-gray-500 px-2 py-1.5" onClick={() => setForm(null)}>Откажи</button>
        </div>
      ) : (
        <button className="mt-2 text-sm text-blue-600 hover:underline" onClick={() => setForm({ име: '', сума: '', бележка: '' })}>
          + Сметка, която приложението не вижда
        </button>
      )}

      {err && <div className="mt-2 text-sm text-red-600">{err}</div>}

      {data.отделно && data.отделно.общо > 0 && (
        <div className="mt-3 pt-2 border-t border-gray-100 text-xs text-gray-500">
          Отделно, не се броят (цената се мени): 🥇 злато {fmt0(data.отделно.злато)} · 🥈 сребро {fmt0(data.отделно.сребро)} ·
          💼 Болгар {fmt0(data.отделно.болгар)} = <b>{fmt0(data.отделно.общо)} EUR</b>
        </div>
      )}
      <div className="mt-1 text-xs text-gray-400">Банките са по последното качено извлечение — за точна сума качи свежо.</div>
    </div>
  )
}
