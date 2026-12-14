// Къде отидоха парите — месец по месец, до всяко плащане.
// Данни: GET /api/personal/spending?month= — backend/lib/spending.js.
//
// Подредба: горе трите числа (влязоха, излязоха, остана) и една лента с
// изходящите по видове (живот, кредити, фирма, имущество, прехвърлено); после
// колко плащания нямат група; после видовете → групите → търговците →
// плащанията. Всяко плащане може да получи група и бележка „за какво е“,
// по едно или няколко наведнъж; търговецът — правило „винаги в тази група“.
// Нищо от това не пипа счетоводните категории.

import React, { useState, useEffect, useCallback, useMemo } from 'react'
import { apiFetch } from '../api'

const API = import.meta.env.VITE_API_URL || ''
const BASE = `${API}/api/personal/spending`

// Цветът следва вида (фиксиран ред, същата проверена палитра като „Събрани пари“).
const KIND_COLOR = { 'живот': '#257de0', 'кредити': '#f47230', 'фирма': '#00b894', 'имущество': '#f2a600', 'прехвърлено': '#ee7fac' }
const MONTHS = ['януари', 'февруари', 'март', 'април', 'май', 'юни', 'юли', 'август', 'септември', 'октомври', 'ноември', 'декември']
const fmt0 = n => Math.round(n || 0).toLocaleString('bg-BG')
const fmt = n => (n || 0).toLocaleString('bg-BG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const monthName = m => { const [y, mm] = String(m || '').split('-'); return mm ? `${MONTHS[Number(mm) - 1]} ${y}` : '' }
const bgDay = d => (d ? String(d).slice(8, 10) + '.' + String(d).slice(5, 7) : '')
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`

export default function SpendingCard() {
  const [month, setMonth] = useState(null)       // null → сървърът дава миналия месец
  const [data, setData] = useState(null)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const [open, setOpen] = useState({})           // ключ на група / търговец → разгънат
  const [picked, setPicked] = useState(new Set()) // избрани плащания
  const [bulk, setBulk] = useState({ група: '', бележка: '' })
  const [edit, setEdit] = useState(null)         // { id, група, бележка }
  const [showIn, setShowIn] = useState(false)

  const load = useCallback((m) => {
    apiFetch(BASE + (m ? `?month=${m}` : '')).then(r => r.json()).then(j => {
      if (j.error) { setErr(j.error); return }
      setErr(''); setData(j); setMonth(j.месец)
    }).catch(e => setErr(e.message))
  }, [])
  useEffect(() => { load(null) }, [load])

  const send = async (method, path, body) => {
    setBusy(true)
    try {
      const r = await apiFetch(BASE + path, { method, body: body ? JSON.stringify(body) : undefined })
      const j = await r.json().catch(() => ({}))
      if (!r.ok) { setErr(j.error || `Грешка ${r.status}`); return false }
      setErr(''); load(month); return true
    } finally { setBusy(false) }
  }

  const groupsByKind = useMemo(() => {
    const out = {}
    for (const g of data?.групи || []) (out[g.вид] ||= []).push(g)
    return out
  }, [data])

  if (!data) {
    return err
      ? <div className="bg-white rounded-xl border border-red-200 p-4 text-sm text-red-700">Разходите не се заредиха: {err}</div>
      : <div className="bg-white rounded-xl border border-gray-200 p-4 h-40 animate-pulse"/>
  }

  const months = data.месеци || []
  const idx = months.indexOf(data.месец)
  const older = idx >= 0 ? months[idx + 1] : months[0]
  const newer = idx > 0 ? months[idx - 1] : null
  const go = m => { setOpen({}); setPicked(new Set()); setEdit(null); load(m) }
  const toggle = k => setOpen(o => ({ ...o, [k]: !o[k] }))
  const pick = (ids, on) => setPicked(p => { const n = new Set(p); ids.forEach(id => (on ? n.add(id) : n.delete(id))); return n })
  const outTotal = data.излезли.общо || 0
  const unknown = data.без_група

  const saveBulk = async () => {
    const body = { ids: [...picked] }
    if (bulk.група) body.група = bulk.група
    if (bulk.бележка.trim()) body.бележка = bulk.бележка.trim()
    if (!body.група && !body.бележка) return
    if (await send('PUT', '/tags', body)) { setPicked(new Set()); setBulk({ група: '', бележка: '' }) }
  }
  const saveEdit = async () => {
    if (await send('PUT', '/tags', { ids: [edit.id], група: edit.група || null, бележка: edit.бележка })) setEdit(null)
  }
  const setRule = (m, група) => (група
    ? send('POST', '/rules', { ключ: m.ключ, име: m.име, група })
    : m.правило && send('DELETE', `/rules/${m.правило.id}`))

  const groupSelect = ({ value, onChange, empty = '— група —', className = '' }) => (
    <select value={value || ''} onChange={e => onChange(e.target.value)} disabled={busy}
            className={`border border-slate-300 rounded px-1.5 py-1 text-sm bg-white ${className}`}>
      <option value="">{empty}</option>
      {(data.видове_всички || []).map(k => (
        <optgroup key={k.ключ} label={k.етикет}>
          {(groupsByKind[k.ключ] || []).map(g => <option key={g.ключ} value={g.ключ}>{g.иконка} {g.етикет}</option>)}
        </optgroup>
      ))}
    </select>
  )

  return (
    <section className="bg-white rounded-xl border border-gray-200 shadow-sm p-5" aria-label="Къде отидоха парите">
      {/* Заглавие и месец */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-base font-semibold text-slate-800">Къде отидоха парите</h3>
        <div className="flex items-center gap-1 text-sm">
          <button onClick={() => go(older)} disabled={!older || busy} aria-label="По-стар месец"
                  className="px-2 py-1 rounded hover:bg-slate-100 disabled:opacity-30">‹</button>
          <span className="min-w-[8.5rem] text-center font-medium text-slate-700">{monthName(data.месец)}</span>
          <button onClick={() => go(newer)} disabled={!newer || busy} aria-label="По-нов месец"
                  className="px-2 py-1 rounded hover:bg-slate-100 disabled:opacity-30">›</button>
        </div>
      </div>

      {/* Трите числа */}
      <dl className="mt-3 grid grid-cols-3 gap-3">
        <button className="text-left" onClick={() => setShowIn(v => !v)} aria-expanded={showIn}>
          <dt className="text-xs text-slate-500">Влязоха ›</dt>
          <dd className="text-xl sm:text-2xl font-semibold text-slate-900">{fmt0(data.влезли.общо)} €</dd>
        </button>
        <div>
          <dt className="text-xs text-slate-500">Излязоха</dt>
          <dd className="text-xl sm:text-2xl font-semibold text-slate-900">{fmt0(outTotal)} €</dd>
        </div>
        <div>
          <dt className="text-xs text-slate-500">Останаха</dt>
          <dd className={`text-xl sm:text-2xl font-semibold ${data.остана >= 0 ? 'text-emerald-700' : 'text-red-700'}`}>
            {data.остана >= 0 ? '' : '−'}{fmt0(Math.abs(data.остана))} €
          </dd>
        </div>
      </dl>

      {showIn && (
        <ul className="mt-2 text-sm divide-y divide-slate-100 border-y border-slate-100">
          {data.влезли.групи.map(g => (
            <li key={g.ключ}>
              <button className="w-full flex justify-between py-1.5 hover:bg-slate-50" onClick={() => toggle('in:' + g.ключ)} aria-expanded={!!open['in:' + g.ключ]}>
                <span className="text-slate-700">{g.етикет} <span className="text-slate-400">· {g.брой}</span></span>
                <span className="font-medium text-slate-900">{fmt(g.общо)} €</span>
              </button>
              {open['in:' + g.ключ] && (
                <ul className="pb-2 pl-3 text-xs text-slate-600">
                  {g.редове.map(r => (
                    <li key={r.id} className="flex justify-between gap-2 py-0.5">
                      <span className="truncate">{bgDay(r.дата)} {r.търговец}</span><span className="shrink-0">{fmt(r.сума)} €</span>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      )}

      {/* Лентата: изходящите по видове */}
      {outTotal > 0 && (
        <div className="mt-4">
          <div className="flex h-3 w-full overflow-hidden rounded-full bg-slate-100" role="img"
               aria-label={data.излезли.видове.map(k => `${k.етикет} ${fmt0(k.общо)} €`).join(', ')}>
            {data.излезли.видове.filter(k => k.общо > 0).map((k, i) => (
              <div key={k.ключ} title={`${k.етикет}: ${fmt0(k.общо)} €`}
                   style={{ width: `${(k.общо / outTotal) * 100}%`, background: KIND_COLOR[k.ключ], marginLeft: i ? 2 : 0 }}/>
            ))}
          </div>
          <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600">
            {data.излезли.видове.map(k => (
              <li key={k.ключ} className="flex items-center gap-1.5">
                <span className="inline-block w-2.5 h-2.5 rounded-sm" style={{ background: KIND_COLOR[k.ключ] }}/>
                {k.етикет} <span className="font-medium text-slate-800">{fmt0(k.общо)} €</span>
              </li>
            ))}
          </ul>
          {data.вътрешни?.брой > 0 && (
            <p className="mt-1 text-xs text-slate-400">
              {plural(data.вътрешни.брой / 2, 'превод', 'превода')} между сметките ({fmt0(data.вътрешни.сума)} €) не са броени.
            </p>
          )}
        </div>
      )}

      {/* Без група */}
      {unknown?.брой > 0 && (
        <button onClick={() => { setOpen(o => ({ ...o, 'g:друго': true })); setTimeout(() => document.getElementById('spend-друго')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50) }}
                className="mt-4 w-full text-left rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900 hover:bg-amber-100">
          {plural(unknown.брой, 'плащане няма', 'плащания нямат')} група — {fmt0(unknown.общо)} €. Кажи за какво са: отбележи ги и избери група отдолу.
        </button>
      )}

      {/* Видове → групи → търговци → плащания */}
      <div className="mt-4 space-y-4">
        {data.излезли.видове.map(k => (
          <div key={k.ключ}>
            <div className="flex items-baseline justify-between border-b border-slate-200 pb-1">
              <h4 className="text-sm font-semibold text-slate-800">
                <span className="inline-block w-2.5 h-2.5 rounded-sm mr-1.5 align-middle" style={{ background: KIND_COLOR[k.ключ] }}/>
                {k.етикет}
              </h4>
              <span className="text-sm font-semibold text-slate-900">{fmt0(k.общо)} €</span>
            </div>
            {k.бележка && <p className="text-xs text-slate-400 mt-0.5">{k.бележка}</p>}
            <ul className="divide-y divide-slate-100">
              {k.групи.map(g => {
                const gk = 'g:' + g.ключ
                const share = outTotal > 0 ? Math.max(0, (g.общо / outTotal) * 100) : 0
                const ids = g.търговци.flatMap(m => m.редове.map(r => r.id))
                return (
                  <li key={g.ключ} id={'spend-' + g.ключ}>
                    <button className={`w-full grid grid-cols-[1fr_6.5rem] items-center gap-x-3 py-2 text-left hover:bg-slate-50 ${g.ключ === 'друго' ? 'text-amber-900' : ''}`}
                            onClick={() => toggle(gk)} aria-expanded={!!open[gk]}>
                      <span className="min-w-0">
                        <span className="text-sm text-slate-800">{g.иконка} {g.етикет}</span>
                        <span className="text-xs text-slate-400 whitespace-nowrap"> · {plural(g.брой, 'плащане', 'плащания')}</span>
                        <span className="mt-1 block h-1 rounded-full bg-slate-100">
                          <span className="block h-1 rounded-full" style={{ width: `${share}%`, background: KIND_COLOR[k.ключ], opacity: 0.55 }}/>
                        </span>
                      </span>
                      <span className="text-sm font-medium text-slate-900 tabular-nums text-right">{fmt(g.общо)} €</span>
                    </button>
                    {open[gk] && (
                      <div className="pb-2 pl-2 sm:pl-6">
                        {g.ключ === 'друго' && (
                          <label className="flex items-center gap-2 text-xs text-slate-500 py-1">
                            <input type="checkbox" className="m-0" checked={ids.every(id => picked.has(id))} onChange={e => pick(ids, e.target.checked)}/>
                            избери всички {g.брой}
                          </label>
                        )}
                        <ul className="divide-y divide-slate-50">
                          {g.търговци.map(m => {
                            const mk = `m:${g.ключ}:${m.ключ}`
                            return (
                              <li key={m.ключ} className="py-1">
                                <div className="flex items-center gap-2">
                                  <input type="checkbox" className="m-0 shrink-0" aria-label={`Избери ${m.име}`}
                                         checked={m.редове.every(r => picked.has(r.id))}
                                         onChange={e => pick(m.редове.map(r => r.id), e.target.checked)}/>
                                  <button className="flex-1 min-w-0 flex items-center justify-between gap-2 text-left text-sm hover:underline"
                                          onClick={() => toggle(mk)} aria-expanded={!!open[mk]}>
                                    <span className="truncate text-slate-700">{m.име}{m.брой > 1 && <span className="text-slate-400"> ×{m.брой}</span>}</span>
                                    <span className="shrink-0 tabular-nums text-slate-800">{fmt(m.общо)} €</span>
                                  </button>
                                </div>
                                {open[mk] && (
                                  <div className="mt-1 ml-5 space-y-1">
                                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                                      <span>Винаги {m.правило ? 'е в' : 'слагай в'}:</span>
                                      {groupSelect({ value: m.правило?.група, empty: m.правило ? '— махни правилото —' : '— не —',
                                                     onChange: v => setRule(m, v), className: 'text-xs py-0.5' })}
                                    </div>
                                    {m.редове.map(r => (
                                      <div key={r.id} className="rounded border border-slate-100 px-2 py-1 text-xs">
                                        <div className="flex items-start gap-2">
                                          <input type="checkbox" className="m-0 mt-0.5 shrink-0" aria-label="Избери плащането"
                                                 checked={picked.has(r.id)} onChange={e => pick([r.id], e.target.checked)}/>
                                          <span className="text-slate-500 shrink-0 tabular-nums">{bgDay(r.дата)}</span>
                                          <span className="flex-1 min-w-0 text-slate-600">
                                            {r.бележка && <span className="block text-slate-900 font-medium">{r.бележка}</span>}
                                            <span className="block truncate" title={r.текст}>{r.текст || r.контрагент}</span>
                                            <span className="block text-slate-400">{r.сметка}{r.източник === 'ръчно' ? ' · групата е избрана ръчно' : r.източник === 'правило' ? ' · по правило' : ''}</span>
                                          </span>
                                          <span className={`shrink-0 tabular-nums ${r.сума < 0 ? 'text-emerald-700' : 'text-slate-800'}`}>{fmt(r.сума)} €</span>
                                          <button className="shrink-0 text-blue-700 hover:underline" disabled={busy}
                                                  onClick={() => setEdit(edit?.id === r.id ? null : { id: r.id, група: r.източник === 'ръчно' ? r.група : '', бележка: r.бележка })}>
                                            {r.бележка ? 'Промени' : 'За какво е?'}
                                          </button>
                                        </div>
                                        {edit?.id === r.id && (
                                          <div className="mt-1.5 flex flex-wrap items-center gap-2">
                                            {groupSelect({ value: edit.група, empty: '— групата по подразбиране —', onChange: v => setEdit(e => ({ ...e, група: v })) })}
                                            <input value={edit.бележка} maxLength={300} placeholder="за какво е — напр. „нотариус за земята към имотите“"
                                                   onChange={e => setEdit(x => ({ ...x, бележка: e.target.value }))}
                                                   onKeyDown={e => { if (e.key === 'Enter') saveEdit() }}
                                                   className="flex-1 min-w-[12rem] border border-slate-300 rounded px-2 py-1 text-sm"/>
                                            <button className="px-2.5 py-1 rounded bg-slate-900 text-white text-sm disabled:opacity-50" disabled={busy} onClick={saveEdit}>Запиши</button>
                                            <button className="px-1.5 py-1 text-slate-500 text-sm" onClick={() => setEdit(null)}>Откажи</button>
                                          </div>
                                        )}
                                      </div>
                                    ))}
                                  </div>
                                )}
                              </li>
                            )
                          })}
                        </ul>
                      </div>
                    )}
                  </li>
                )
              })}
            </ul>
          </div>
        ))}
      </div>

      {err && <p className="mt-3 text-sm text-red-700">{err}</p>}

      <p className="mt-4 text-xs text-slate-400">
        Сметките от „Събрани пари“: {(data.сметки || []).join(', ') || '—'}. Групите и бележките са само за този преглед — счетоводните категории не се променят.
      </p>

      {/* Действие за избраните */}
      {picked.size > 0 && (
        <div className="sticky bottom-2 mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-slate-300 bg-white/95 backdrop-blur px-3 py-2 shadow-md">
          <span className="text-sm text-slate-700">{plural(picked.size, 'избрано плащане', 'избрани плащания')}</span>
          {groupSelect({ value: bulk.група, onChange: v => setBulk(b => ({ ...b, група: v })) })}
          <input value={bulk.бележка} maxLength={300} placeholder="бележка (по желание) — напр. „почивка в Италия“"
                 onChange={e => setBulk(b => ({ ...b, бележка: e.target.value }))}
                 className="flex-1 min-w-[10rem] border border-slate-300 rounded px-2 py-1 text-sm"/>
          <button className="px-3 py-1 rounded bg-slate-900 text-white text-sm disabled:opacity-50"
                  disabled={busy || (!bulk.група && !bulk.бележка.trim())} onClick={saveBulk}>Запиши</button>
          <button className="px-1.5 py-1 text-slate-500 text-sm" onClick={() => setPicked(new Set())}>Откажи</button>
        </div>
      )}
    </section>
  )
}
