// Събрани пари (в брой) срещу остатъка по предварителните договори
// (Симеоновско 12). Данни: GET /api/personal/savings — backend/lib/savingsSummary.js
// (сумата и редовете) + lib/savingsHistory.js (история, темпо, прогноза).
//
// Подредба: горе двата отговора — колко имам и стигат ли при сегашното темпо;
// под тях една лента до целта, оцветена по сметки (цветът е легендата на
// списъка долу) с чертичка докъде стигам на срока; после графиката и сметките.

import React, { useState, useEffect, useCallback, useMemo } from 'react'
import { apiFetch } from '../api'
import {
  ComposedChart, Area, Line, XAxis, YAxis, CartesianGrid, Tooltip, ReferenceLine, ResponsiveContainer,
} from 'recharts'

const API = import.meta.env.VITE_API_URL || ''
const BASE = `${API}/api/personal/savings`

// Категорийна палитра (проверена за цветна слепота в този ред) — цветът следва сметката, не мястото ѝ.
const SERIES = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647']
const INK = '#0f172a', MUTED = '#64748b', HAIR = '#e2e8f0', TRACK = '#e8edf3'
const VERDICT = { ok: 'var(--pos, #1F9D63)', warn: 'var(--warn, #B5872F)', bad: 'var(--neg, #CF5247)' }

const MON = ['яну', 'фев', 'мар', 'апр', 'май', 'юни', 'юли', 'авг', 'сеп', 'окт', 'ное', 'дек']
const fmt0 = n => Math.round(n || 0).toLocaleString('bg-BG')
const eur = n => `${fmt0(n)} €`
const fmt = n => (n || 0).toLocaleString('bg-BG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const k = n => `${Math.round((n || 0) / 1000).toLocaleString('bg-BG')} хил.`
const bgDate = d => (d ? String(d).slice(0, 10).split('-').reverse().join('.') : '—')
const ts = iso => Date.parse(String(iso).slice(0, 10) + 'T00:00:00Z')
const monLabel = t => { const d = new Date(t); return `${MON[d.getUTCMonth()]} ${String(d.getUTCFullYear()).slice(2)}` }
const daysOld = d => (d ? Math.floor((Date.now() - ts(d)) / 864e5) : null)

// Цветът следва сметката и не се сменя, когато салдата се разместят: първото
// виждане раздава свободните цветове по големина (най-голямата — първия),
// после изборът се помни в браузъра.
const COLOR_KEY = 'skyrent_savings_colors'
function colorMap(rows) {
  let saved = {}
  try { saved = JSON.parse(localStorage.getItem(COLOR_KEY) || '{}') || {} } catch { saved = {} }
  const taken = new Set(Object.values(saved))
  const fresh = rows.filter(r => !(r.ключ in saved)).sort((a, b) => (b.сума || 0) - (a.сума || 0))
  for (const r of fresh) {
    const slot = SERIES.findIndex((_, i) => !taken.has(i))
    if (slot < 0) break
    saved[r.ключ] = slot; taken.add(slot)
  }
  try { localStorage.setItem(COLOR_KEY, JSON.stringify(saved)) } catch { /* без памет — цветовете пак са верни за сесията */ }
  return Object.fromEntries(rows.map(r => [r.ключ, saved[r.ключ] != null ? SERIES[saved[r.ключ]] : '#94a3b8']))
}

export default function SavingsCard() {
  const [data, setData] = useState(null)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const [form, setForm] = useState(null)       // { id?, име, сума, бележка }
  const [confirmDel, setConfirmDel] = useState(null)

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
    if (await (form.id ? send('PUT', `/items/${form.id}`, body) : send('POST', '/items', body))) setForm(null)
  }

  const colors = useMemo(() => (data ? colorMap(data.редове) : {}), [data])
  const hasManual = !!data?.редове?.some(r => r.вид === 'ръчно')

  if (!data) {
    return err
      ? <div className="bg-white rounded-xl border border-red-200 p-4 text-sm text-red-700">Събраните пари не се заредиха: {err}</div>
      : <div className="bg-white rounded-xl border border-gray-200 p-4 h-40 animate-pulse"/>
  }

  const g = data.цел
  const h = data.история
  const pace = h?.темпо
  const proj = h?.прогноза
  const whole = g?.сума || data.общо || 1
  const shortBy = proj && !proj.стига ? -proj.разлика : 0
  const tone = !proj ? null : proj.стига ? 'ok' : shortBy <= whole * 0.1 ? 'warn' : 'bad'
  // ДДС-то се плаща на акта и се връща от НАП около 3 месеца по-късно.
  const vatBack = g?.ддс_обратно > 0 ? g.ддс_обратно : 0
  const netTone = !proj || proj.разлика_нето == null ? null
    : proj.стига_нето ? 'ok' : -proj.разлика_нето <= whole * 0.1 ? 'warn' : 'bad'
  const paceWin = pace ? `${MON[new Date(ts(pace.от) + 2 * 864e5).getUTCMonth()]}–${MON[new Date(ts(pace.до)).getUTCMonth()]}` : ''

  return (
    <section className="bg-white rounded-xl border border-gray-200 shadow-sm p-5" aria-label="Събрани пари">
      {/* Заглавие и срок */}
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h3 className="text-base font-semibold text-slate-800">
          {g ? `Пари за ${g.име}` : 'Събрани пари'}
        </h3>
        {g?.срок && (
          <div className="text-sm text-slate-500">
            Срок {bgDate(g.срок)}{g.месеци != null ? `, след ${g.месеци} мес.` : ''}
          </div>
        )}
      </div>

      {/* Двата отговора */}
      <div className="mt-3 grid gap-4 md:grid-cols-[1fr_auto] md:items-end">
        <div>
          <div className="text-[40px] leading-none font-semibold text-slate-900 tracking-tight">{fmt0(data.общо)} €</div>
          <div className="mt-1.5 text-[15px] text-slate-600">
            {g ? <>събрани от <span className="text-slate-900 font-medium">{fmt0(g.сума)} €</span>{vatBack ? ' с ДДС' : ''}, това са {(g.покрито_pct || 0).toLocaleString('bg-BG')}%</>
               : 'в брой, без имоти и метали'}
          </div>
        </div>
        {g && (
          proj ? (
            <div className="md:text-right md:max-w-[340px]" style={{ color: VERDICT[tone] }}>
              <div className="text-sm font-medium">
                {tone === 'ok' ? '✓ При сегашното темпо стигат' : '⚠ При сегашното темпо не стигат'}{vatBack ? ' за акта' : ''}
              </div>
              <div className="text-2xl font-semibold leading-tight">
                {tone === 'ok' ? `+${fmt0(proj.разлика)} €` : `−${fmt0(shortBy)} €`}
              </div>
              <div className="text-xs text-slate-500">на {bgDate(g.срок)} ще има ≈ {fmt0(proj.към_срока)} €</div>
              {netTone && (
                <div className="mt-2 text-sm font-medium" style={{ color: VERDICT[netTone] }}>
                  след връщането на ДДС: {proj.стига_нето ? `+${fmt0(proj.разлика_нето)} €` : `−${fmt0(-proj.разлика_нето)} €`}
                </div>
              )}
            </div>
          ) : (
            <div className="md:text-right text-sm text-slate-500 md:max-w-[300px]">
              Темпото ще се види, когато има два пълни месеца, проверени срещу извлеченията.
            </div>
          )
        )}
      </div>

      {/* Лентата до целта: сегменти по сметки + чертичка на прогнозата */}
      <SegmentBar rows={data.редове} colors={colors} whole={whole} proj={g ? proj : null} tone={tone} vatBack={vatBack}/>
      {vatBack > 0 && (
        <p className="mt-1 text-xs text-slate-500">
          На акта се плащат {fmt0(g.сума)} € с ДДС. ДДС-то, {fmt0(vatBack)} €, НАП го връща около 3 месеца след това, така че
          накрая остават вложени {fmt0(g.нето)} €. Дотогава тези {fmt0(vatBack)} € трябва да ги има — от спестяванията или от кредит.
        </p>
      )}

      {/* Три числа за действие */}
      {g && (
        <dl className="mt-4 grid grid-cols-1 sm:grid-cols-3 border-y border-slate-100 divide-y sm:divide-y-0 sm:divide-x divide-slate-100">
          <Fact label="Нужни на месец" value={`${fmt0(g.нужно_месечно)} €`} note={g.месеци ? `за ${g.месеци} месеца` : 'срокът е минал'}/>
          <Fact label="Сега растат с" value={pace ? `${fmt0(pace.на_месец)} € на месец` : '—'}
                note={pace ? `средно за ${paceWin}, всички сметки в сбора` : 'няма достатъчно проверени месеци'}
                tone={pace && g.нужно_месечно ? (pace.на_месец >= g.нужно_месечно ? 'ok' : 'bad') : null}/>
          <Fact label="Остават" value={`${fmt0(g.остава)} €`} note={vatBack ? `до сумата с ДДС; без ДДС-то — ${fmt0(g.остава_нето)} €` : 'до пълната сума'}/>
        </dl>
      )}

      {/* Графика: реален сбор + прогноза до срока */}
      {g && h && <GrowthChart h={h} g={g} proj={proj} tone={tone}/>}

      {/* Къде са парите */}
      <div className="mt-5">
        <div className="flex items-baseline justify-between">
          <h4 className="text-sm font-semibold text-slate-800">Къде са парите</h4>
          <span className="text-xs text-slate-400">отметката решава дали се брои</span>
        </div>
        <ul className="mt-1 divide-y divide-slate-100">
          {data.редове.map(row => {
            const share = row.включен && data.общо > 0 ? Math.round((row.сума / data.общо) * 100) : null
            // банка: старо = отдавна не е качено извлечение (сметка без движения не е стара)
            const fresh = [row.към_дата, row.качено].filter(Boolean).sort().pop()
            const age = daysOld(fresh)
            const stale = row.източник !== 'на живо' && age != null && age > 31
            const actions = row.вид !== 'ръчно' ? null : confirmDel === row.id ? (
              <span className="inline-flex items-center gap-1 text-xs">
                <button className="px-2 py-0.5 rounded bg-red-600 text-white" disabled={busy}
                        onClick={() => { setConfirmDel(null); send('DELETE', `/items/${row.id}`) }}>Махни</button>
                <button className="px-1.5 py-0.5 text-slate-500" onClick={() => setConfirmDel(null)}>Остави</button>
              </span>
            ) : (
              <span className="inline-flex items-center gap-3 sm:gap-2 text-xs">
                <button className="text-blue-700 hover:underline" disabled={busy}
                        onClick={() => setForm({ id: row.id, име: row.име, сума: String(row.сума), бележка: row.бележка })}>Обнови</button>
                <button className="text-slate-400 hover:text-red-600" disabled={busy} aria-label={`Махни ${row.име}`}
                        onClick={() => setConfirmDel(row.id)}>✕</button>
              </span>
            )
            return (
              <li key={row.ключ} className={`py-2 flex items-center gap-2 sm:gap-3 text-sm ${row.включен ? '' : 'opacity-50'}`}>
                <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ background: row.включен ? colors[row.ключ] : '#cbd5e1' }}/>
                <div className="flex-1 min-w-0">
                  <div className="text-slate-800 sm:truncate">{row.име}</div>
                  <div className="text-xs text-slate-500 sm:truncate">
                    {row.източник === 'на живо' ? 'на живо' : `${row.източник}, към ${bgDate(row.към_дата)}`}
                    {row.качено && row.качено > String(row.към_дата || '') && <span>, извлечение качено {bgDate(row.качено)}</span>}
                    {row.висящи && <span className="text-slate-500">, без {row.висящи.брой} неосчетоводени ({fmt(row.висящи.сума)} €)</span>}
                    {stale && <span className="ml-1.5 font-medium" style={{ color: VERDICT.warn }}>отпреди {age} дни, {row.вид === 'банка' ? 'качи извлечение' : 'обнови салдото'}</span>}
                    {row.бележка ? <span className="hidden sm:inline text-slate-400"> ({row.бележка})</span> : null}
                  </div>
                  {actions && <div className="sm:hidden mt-1">{actions}</div>}
                </div>
                <span className="hidden sm:inline-block w-10 text-right text-xs text-slate-400 tabular-nums">{share != null ? `${share}%` : ''}</span>
                <span className="w-24 sm:w-28 shrink-0 text-right font-medium text-slate-900 tabular-nums">{row.сума == null ? 'няма салдо' : fmt(row.сума)}</span>
                <Switch on={row.включен} disabled={busy || row.сума == null} onClick={() => toggle(row)}
                        label={`${row.включен ? 'Не брой' : 'Брой'} ${row.име}`}/>
                {hasManual && <span className="hidden sm:flex w-[5.5rem] shrink-0 justify-end">{actions}</span>}
              </li>
            )
          })}
        </ul>

        {form ? (
          <div className="mt-2 grid gap-2 sm:grid-cols-[1fr_9rem_1fr_auto] items-end bg-slate-50 rounded-lg p-3">
            <label className="text-xs text-slate-500">Сметка
              <input className="mt-0.5 block w-full border border-slate-300 rounded px-2 py-1.5 text-sm text-slate-900" value={form.име} autoFocus
                     placeholder="напр. Revolut" onChange={e => setForm({ ...form, име: e.target.value })}/>
            </label>
            <label className="text-xs text-slate-500">Салдо днес, €
              <input className="mt-0.5 block w-full border border-slate-300 rounded px-2 py-1.5 text-sm text-slate-900 text-right" value={form.сума}
                     inputMode="decimal" onChange={e => setForm({ ...form, сума: e.target.value })}/>
            </label>
            <label className="text-xs text-slate-500">Бележка
              <input className="mt-0.5 block w-full border border-slate-300 rounded px-2 py-1.5 text-sm text-slate-900" value={form.бележка || ''}
                     onChange={e => setForm({ ...form, бележка: e.target.value })}/>
            </label>
            <div className="flex gap-1">
              <button className="bg-slate-900 text-white text-sm rounded px-3 py-1.5 disabled:opacity-40"
                      disabled={busy || !form.име?.trim() || !String(form.сума).trim()} onClick={save}>
                {form.id ? 'Запази салдото' : 'Добави'}
              </button>
              <button className="text-sm text-slate-500 px-2" onClick={() => setForm(null)}>Откажи</button>
            </div>
          </div>
        ) : (
          <button className="mt-2 text-sm text-blue-700 hover:underline" onClick={() => setForm({ име: '', сума: '', бележка: '' })}>
            + Сметка, която приложението не вижда
          </button>
        )}
        {err && <div className="mt-2 text-sm text-red-600">{err}</div>}
      </div>

      {/* Извън сбора */}
      <div className="mt-4 pt-3 border-t border-slate-100 text-xs text-slate-500 leading-relaxed">
        {data.отделно && data.отделно.общо > 0 && (
          <div>
            Извън сбора, защото цената им се мени: злато {eur(data.отделно.злато)}, сребро {eur(data.отделно.сребро)},
            Болгар {eur(data.отделно.болгар)}. Заедно {eur(data.отделно.общо)}
            {g ? `, или ${Math.round((data.отделно.общо / g.сума) * 100)}% от остатъка` : ''}.
          </div>
        )}
        <div className="text-slate-400">Банките са по последното качено извлечение; графиката показва само месеци, които съвпадат с извлеченията.</div>
      </div>
    </section>
  )
}

function SegmentBar({ rows, colors, whole, proj, tone, vatBack = 0 }) {
  const parts = rows.filter(r => r.включен && r.сума > 0)
  const pos = proj ? Math.min(100, (proj.към_срока / whole) * 100) : null
  return (
    <div className="mt-5 relative" aria-hidden="true">
      <div className="flex h-3.5 rounded-full overflow-hidden gap-[2px] relative" style={{ background: TRACK }}>
        {vatBack > 0 && (
          <div className="absolute inset-y-0 right-0" title={`ДДС ${fmt(vatBack)} € — връща се след акта`}
               style={{ width: `${(vatBack / whole) * 100}%`, background: 'repeating-linear-gradient(135deg, rgba(100,116,139,.28) 0 2px, transparent 2px 6px)' }}/>
        )}
        {parts.map(r => {
          const w = (r.сума / whole) * 100
          return w >= 0.3 ? (
            <div key={r.ключ} title={`${r.име}: ${fmt(r.сума)} €`} style={{ width: `${w}%`, background: colors[r.ключ] }}/>
          ) : null
        })}
      </div>
      {pos != null && (
        <>
          <div className="absolute -top-1 h-[22px] w-[2px] rounded" style={{ left: `calc(${pos}% - 1px)`, background: VERDICT[tone] }}/>
          <div className="mt-1.5 text-[11px] whitespace-nowrap absolute"
               style={{ left: `${pos}%`, transform: `translateX(${pos > 80 ? '-100%' : '-50%'})`, color: VERDICT[tone] }}>
            ≈ {k(proj.към_срока)} на срока
          </div>
        </>
      )}
      <div className={pos != null ? 'h-6' : 'h-1'}/>
    </div>
  )
}

function Fact({ label, value, note, tone }) {
  return (
    <div className="py-3 sm:px-4 first:sm:pl-0 last:sm:pr-0">
      <dt className="text-xs text-slate-500">{label}</dt>
      <dd className="text-lg font-semibold text-slate-900" style={tone ? { color: VERDICT[tone] } : undefined}>{value}</dd>
      <dd className="text-xs text-slate-400">{note}</dd>
    </div>
  )
}

function Switch({ on, disabled, onClick, label }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={onClick}
            className={`relative w-8 h-[18px] rounded-full transition-colors shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 disabled:opacity-40 ${on ? 'bg-slate-800' : 'bg-slate-300'}`}>
      <span className={`absolute top-[2px] w-[14px] h-[14px] rounded-full bg-white transition-all ${on ? 'left-[16px]' : 'left-[2px]'}`}/>
    </button>
  )
}

function GrowthChart({ h, g, proj, tone }) {
  const proven = h.месеци.filter(m => m.доказано)
  if (proven.length < 2) return null
  const last = proven[proven.length - 1]
  const end = ts(g.срок)
  const data = proven.map(m => ({ x: ts(m.дата), факт: m.сума, прогноза: m === last && proj ? m.сума : null,
    нужно: m === last ? m.сума : null, текущ: m.текущ }))
  data.push({ x: end, факт: null, прогноза: proj ? proj.към_срока : null, нужно: g.сума })
  const yMax = Math.ceil(Math.max(g.сума, proj?.към_срока || 0) * 1.08 / 50000) * 50000
  const start = data[0].x
  const ticks = []
  const s0 = new Date(start)
  for (let t = Date.UTC(s0.getUTCFullYear(), s0.getUTCMonth() + 1, 1); t <= end; t = Date.UTC(new Date(t).getUTCFullYear(), new Date(t).getUTCMonth() + 3, 1)) ticks.push(t)
  const line = VERDICT[tone] || MUTED

  return (
    <div className="mt-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h4 className="text-sm font-semibold text-slate-800">Как растат</h4>
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-500">
          <span className="flex items-center gap-1.5"><span className="w-4 h-[2px]" style={{ background: INK }}/>сбор в края на месеца</span>
          <span className="flex items-center gap-1.5"><span className="w-4 border-t-2 border-dotted" style={{ borderColor: MUTED }}/>нужният път</span>
          {proj && <span className="flex items-center gap-1.5"><span className="w-4 border-t-2 border-dashed" style={{ borderColor: line }}/>при сегашното темпо</span>}
        </div>
      </div>
      <div className="h-[230px] mt-2">
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={data} margin={{ top: 18, right: 12, bottom: 0, left: 0 }}>
            <CartesianGrid stroke={HAIR} vertical={false}/>
            <XAxis dataKey="x" type="number" scale="time" domain={[start, end]} ticks={ticks} tickFormatter={monLabel}
                   tick={{ fontSize: 11, fill: MUTED }} axisLine={{ stroke: '#cbd5e1' }} tickLine={false}/>
            <YAxis domain={[0, yMax]} tickFormatter={v => (v ? k(v) : '0')} tick={{ fontSize: 11, fill: MUTED }}
                   axisLine={false} tickLine={false} width={64}/>
            <ReferenceLine y={g.сума} stroke={INK} strokeWidth={1}
                           label={{ value: `Остатък ${fmt0(g.сума)} €${g.ддс_обратно > 0 ? ' с ДДС' : ''}`, position: 'insideTopLeft', fontSize: 11, fill: INK, dy: -16 }}/>
            {g.ддс_обратно > 0 && (
              <ReferenceLine y={g.нето} stroke={MUTED} strokeWidth={1} strokeDasharray="2 3"
                             label={{ value: `без ДДС-то ${fmt0(g.нето)} €`, position: 'insideTopLeft', fontSize: 11, fill: MUTED, dy: -16 }}/>
            )}
            <Tooltip content={<ChartTip/>} cursor={{ stroke: '#cbd5e1' }}/>
            <Area dataKey="факт" type="linear" stroke={INK} strokeWidth={2} fill={INK} fillOpacity={0.06}
                  dot={{ r: 3, fill: INK, strokeWidth: 0 }} activeDot={{ r: 5 }} connectNulls={false} isAnimationActive={false}/>
            <Line dataKey="нужно" type="linear" stroke={MUTED} strokeWidth={1.5} strokeDasharray="1 4" strokeLinecap="round"
                  dot={false} activeDot={false} connectNulls isAnimationActive={false}/>
            {proj && <Line dataKey="прогноза" type="linear" stroke={line} strokeWidth={2} strokeDasharray="6 5"
                           dot={false} activeDot={{ r: 5 }} connectNulls isAnimationActive={false}/>}
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </div>
  )
}

function ChartTip({ active, payload }) {
  if (!active || !payload?.length) return null
  const p = payload[0].payload
  const isProj = p.факт == null
  return (
    <div className="bg-white border border-slate-200 rounded-lg shadow-sm px-3 py-2 text-xs">
      <div className="text-slate-500">{isProj ? `${bgDate(new Date(p.x).toISOString())}, прогноза` : p.текущ ? `днес, ${bgDate(new Date(p.x).toISOString())}` : `края на ${monLabel(p.x)}`}</div>
      {isProj ? (
        <>
          {p.прогноза != null && <div className="text-sm font-semibold text-slate-900">{fmt0(p.прогноза)} € при сегашното темпо</div>}
          <div className="text-slate-500">нужни {fmt0(p.нужно)} €</div>
        </>
      ) : <div className="text-sm font-semibold text-slate-900">{fmt0(p.факт)} €</div>}
    </div>
  )
}
