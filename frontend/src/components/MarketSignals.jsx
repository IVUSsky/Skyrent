import React, { useCallback, useEffect, useMemo, useState } from 'react'
import {
  ResponsiveContainer, LineChart, Line, BarChart, Bar, XAxis, YAxis, CartesianGrid,
  Tooltip, Legend, ReferenceLine,
} from 'recharts'
import { apiFetch, authUrl } from '../api'

// „Индекс за решения" — три пазарни сигнала (EURIBOR 6M, нови жилищни кредити,
// безработица) → режим за покупките. Данните идват от /api/market-signals.
// Само админ на Sky Capital (org 1). Праговете са в backend/config/market_signals.yaml.

const COLORS = {
  green: { dot: '🟢', word: 'зелено', card: 'border-green-300 bg-green-50', text: 'text-green-800' },
  amber: { dot: '🟡', word: 'жълто', card: 'border-amber-300 bg-amber-50', text: 'text-amber-800' },
  red:   { dot: '🔴', word: 'червено', card: 'border-red-300 bg-red-50', text: 'text-red-800' },
  grey:  { dot: '⚪', word: 'няма данни', card: 'border-gray-200 bg-gray-50', text: 'text-gray-600' },
}
const REGIME_STYLE = {
  normal:  'bg-green-600',
  caution: 'bg-amber-500',
  pause:   'bg-red-600',
}
const SOURCES = {
  seed: 'начални данни (заданието)', manual: 'въведено на ръка',
  ecb_avg: 'ЕЦБ — средно за месеца', ecb_mir: 'ЕЦБ MIR (= данните на БНБ)', eurostat: 'Евростат',
}
const SERIES_LABEL = {
  euribor_6m: 'EURIBOR 6M (%)', housing_loans: 'Нови жилищни кредити (млн. €)',
  unemployment_bg: 'Безработица България (%)', employment_sofia: 'Заетост София (%)',
  market_yield: 'Пазарна наемна доходност (%)',
  house_prices_bg: 'Цени на жилищата, год. изменение (%)', rents_bg: 'Наеми, год. изменение (%)',
}
const PERIOD_HINT = {
  euribor_6m: 'ГГГГ-ММ-ДД', housing_loans: 'ГГГГ-ММ', unemployment_bg: 'ГГГГ-Qn', employment_sofia: 'ГГГГ-Qn',
  market_yield: 'ГГГГ-Qn', house_prices_bg: 'ГГГГ-Qn', rents_bg: 'ГГГГ-ММ',
}
const FETCH_LABEL = { euribor: 'EURIBOR', housing_loans: 'Кредити', unemployment: 'Безработица', prices_rents: 'Цени/наеми' }
const MONTHS = ['яну', 'фев', 'мар', 'апр', 'май', 'юни', 'юли', 'авг', 'сеп', 'окт', 'ное', 'дек']

const num = (n, d = 2) => n == null || isNaN(n) ? '—' : Number(n).toLocaleString('bg-BG', { minimumFractionDigits: d, maximumFractionDigits: d })
const signed = (n, d = 2, suffix = '') => n == null ? '—' : `${n > 0 ? '+' : n < 0 ? '−' : '±'}${num(Math.abs(n), d)}${suffix}`
const money = n => n == null ? '—' : `${num(n, 2)} €`
const dmy = s => /^\d{4}-\d{2}-\d{2}/.test(s || '') ? `${s.slice(8, 10)}.${s.slice(5, 7)}.${s.slice(0, 4)}` : (s || '—')
const when = iso => iso ? new Date(iso).toLocaleString('bg-BG', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—'
const quarterLabel = p => String(p || '').replace(/^(\d{4})-Q(\d)$/, 'Q$2 $1')
const periodLabel = p => /^\d{4}-\d{2}$/.test(p || '') ? `${MONTHS[Number(p.slice(5, 7)) - 1]} ${p.slice(0, 4)}`
  : /^\d{4}-Q\d$/.test(p || '') ? quarterLabel(p) : dmy(p)
const minus = s => String(s).replace('-', '−')

function SignalCard({ title, s, value, sub, change, compare, rule, source, children }) {
  const c = COLORS[s?.color] || COLORS.grey
  const src = source || (s?.source && (SOURCES[s.source] || s.source))
  return (
    <div className={`rounded-xl border-2 p-4 ${c.card}`}>
      <div className="flex items-start justify-between gap-2">
        <div className="text-sm font-semibold text-gray-700">{title}</div>
        <div className={`text-xs font-bold uppercase whitespace-nowrap ${c.text}`}>{c.dot} {c.word}</div>
      </div>
      <div className="mt-2 text-2xl font-bold text-gray-900">{value}</div>
      <div className="text-sm text-gray-600">{sub ?? periodLabel(s?.period)}</div>
      {change && <div className={`mt-1 text-sm font-medium ${c.text}`}>{change}</div>}
      {compare && <div className="text-xs text-gray-500">{compare}</div>}
      {children}
      {s?.note && <div className="mt-1 text-xs text-amber-700">⚠ {s.note}</div>}
      <div className="mt-2 text-xs text-gray-500">{rule}</div>
      {src && <div className="text-xs text-gray-400">Източник: {src}</div>}
    </div>
  )
}

// Показателите на портфейла — всеки със своя цвят.
const CHECK_LABEL = {
  occupancy: ['Заетост', v => `${num(v, 1)}%`],
  dscr: ['Наеми / вноски', v => `${num(v, 2)}×`],
  relet_rent: ['Наем при нов наемател', v => signed(v, 1, '%')],
  vacancy_days: ['Празни дни при смяна', v => `${num(v, 0)} дни`],
  overdue: ['Просрочени наеми', v => `${num(v, 1)}% от месечните`],
}

export default function MarketSignals({ API }) {
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [flash, setFlash] = useState('')
  const [form, setForm] = useState({ series: 'euribor_6m', period: '', value: '', extra: '' })

  const apply = useCallback(async (r) => {
    const j = await r.json()
    if (!r.ok || j.error) throw new Error(j.error || `Грешка ${r.status}`)
    setData(j)
    return j
  }, [])

  useEffect(() => {
    apiFetch(`${API}/api/market-signals`).then(apply).catch(e => setError(e.message))
  }, [API, apply])

  const run = async (fn, okMsg) => {
    setBusy(true); setError(''); setFlash('')
    try {
      const j = await fn()
      const reasons = j?.notified?.reasons || []
      setFlash([typeof okMsg === 'function' ? okMsg(j) : okMsg, reasons.length ? `Изпратено известие: ${reasons.join('; ')}` : ''].filter(Boolean).join(' · '))
    } catch (e) { setError(e.message) } finally { setBusy(false) }
  }

  const refresh = () => run(
    () => apiFetch(`${API}/api/market-signals/refresh`, { method: 'POST' }).then(apply),
    j => {
      const bad = Object.entries(j.fetch || {}).filter(([, v]) => !v.ok).map(([k]) => FETCH_LABEL[k] || k)
      return bad.length ? `Обновено, но не успях за: ${bad.join(', ')}` : 'Данните са обновени.'
    },
  )

  const saveManual = (e) => {
    e.preventDefault()
    const body = { series: form.series, period: form.period.trim(), value: form.value.replace(',', '.') }
    if (form.series === 'housing_loans' && form.extra) body.extra = form.extra.replace(',', '.')
    run(() => apiFetch(`${API}/api/market-signals/manual`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }).then(apply).then(j => { setForm(f => ({ ...f, period: '', value: '', extra: '' })); return j }), 'Записано.')
  }

  const removeManual = (series, period) => {
    if (!window.confirm(`Да изтрия ли ръчната стойност ${SERIES_LABEL[series]} за ${period}?`)) return
    run(() => apiFetch(`${API}/api/market-signals/manual/${series}/${encodeURIComponent(period)}`, { method: 'DELETE' }).then(apply), 'Изтрито.')
  }

  const charts = useMemo(() => {
    if (!data) return null
    const s = data.series
    const euribor = s.euribor_6m.map(r => ({ period: r.period, label: periodLabel(r.period), value: Number(r.value) }))
    // Скала през 0,5 п.п., винаги с двата прага вътре.
    const te = data.thresholds.euribor_6m, ev = euribor.map(r => r.value)
    const lo = Math.floor(Math.min(...ev, te.amber) * 2) / 2, hi = Math.ceil(Math.max(...ev, te.red) * 2) / 2
    const euTicks = []
    for (let v = lo; v <= hi + 1e-9; v += 0.5) euTicks.push(Number(v.toFixed(1)))
    const loans = s.housing_loans
    const curYear = loans.length ? Number(loans[loans.length - 1].period.slice(0, 4)) : new Date().getFullYear()
    const loanBars = MONTHS.map((m, i) => {
      const mm = String(i + 1).padStart(2, '0')
      const prev = loans.find(r => r.period === `${curYear - 1}-${mm}`)
      const cur = loans.find(r => r.period === `${curYear}-${mm}`)
      return { month: m, [curYear - 1]: prev ? Number(prev.value) : null, [curYear]: cur ? Number(cur.value) : null }
    }).filter(r => r[curYear - 1] != null || r[curYear] != null)
    const quarters = [...new Set([...s.unemployment_bg, ...s.employment_sofia].map(r => r.period))].sort().slice(-8)
    const labour = quarters.map(q => ({
      q: quarterLabel(q),
      unemployment: Number(s.unemployment_bg.find(r => r.period === q)?.value) || null,
      employment: Number(s.employment_sofia.find(r => r.period === q)?.value) || null,
    }))
    return { euribor, euTicks, loanBars, curYear, labour }
  }, [data])

  const manualRows = useMemo(() => !data ? [] : Object.entries(data.series)
    .flatMap(([series, rows]) => rows.filter(r => r.source === 'manual').map(r => ({ ...r, series })))
    .sort((a, b) => (b.updated_at || '').localeCompare(a.updated_at || '')), [data])

  if (error && !data) return <div className="bg-red-50 border border-red-200 text-red-700 rounded-lg px-4 py-3 text-sm">{error}</div>
  if (!data) return <div className="text-gray-500 text-sm">Зареждам пазарните сигнали…</div>

  const { signals: sg, index, thresholds: t } = data
  const eu = sg.euribor_6m, hl = sg.housing_loans, un = sg.unemployment
  const sp = sg.spread || { color: 'grey' }, pf = sg.portfolio || { color: 'grey' }, tr = sp.trend
  const btn = 'px-3 py-1.5 rounded-lg text-sm font-medium border transition-colors disabled:opacity-50'
  const input = 'border border-gray-300 rounded-lg px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500'

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-gray-800">📡 Пазарни сигнали</h2>
          <p className="text-sm text-gray-500">Три сигнала от пазара, доходността спрямо лихвата и нашият портфейл → един „Индекс за решения“ за покупките на имоти. Известие идва само при смяна на цвят.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button disabled={busy} onClick={refresh} className={`${btn} bg-blue-600 text-white border-blue-600 hover:bg-blue-700`}>
            {busy ? '⏳ Обновявам…' : '↻ Обнови данните'}
          </button>
          <button onClick={() => window.open(authUrl(`${API}/api/market-signals/report.html`))}
            className={`${btn} bg-white text-gray-700 border-gray-300 hover:bg-gray-50`}>📄 Отчет</button>
        </div>
      </div>

      {error && <div className="bg-red-50 border border-red-200 text-red-700 rounded-lg px-4 py-2 text-sm">{error}</div>}
      {flash && <div className="bg-blue-50 border border-blue-200 text-blue-800 rounded-lg px-4 py-2 text-sm">{flash}</div>}

      {/* Индекс за решения */}
      <div className="bg-white rounded-xl shadow border border-gray-100 p-5">
        <div className="text-xs font-semibold uppercase tracking-wide text-gray-500">Индекс за решения</div>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <span className={`px-4 py-1.5 rounded-full text-white text-lg font-bold ${REGIME_STYLE[index.regime] || 'bg-gray-500'}`}>{index.label}</span>
          <span className="text-sm text-gray-600">
            {COLORS.red.dot} {data.red_count} червени · {COLORS.amber.dot} {data.amber_count} жълти
          </span>
        </div>
        <div className="mt-3 text-base text-gray-800">{index.conclusion}</div>
        <div className="mt-1 text-sm font-medium text-gray-700">Какво правим: {index.action}</div>
        <div className="mt-3 grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
          {[
            ['normal', '0 червени', 'Нормален режим — купуваме по плана.'],
            ['caution', '1 червен', 'Внимание — нови сделки само далеч под пазара.'],
            ['pause', `${t.rule?.pause_if_red_count_gte ?? 2}+ червени (от петте)`, 'Пауза на покупките — пазим кеш.'],
          ].map(([k, n, txt]) => (
            <div key={k} className={`rounded-lg px-3 py-2 border ${index.regime === k ? 'border-gray-800 bg-gray-50 font-semibold' : 'border-gray-200 text-gray-500'}`}>
              <span className={`inline-block w-2 h-2 rounded-full mr-1.5 ${REGIME_STYLE[k]}`} />{n}: {txt}
            </div>
          ))}
        </div>
      </div>

      {/* Трите сигнала */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <SignalCard title="EURIBOR 6M" s={eu}
          value={eu.value != null ? `${num(eu.value, 3)}%` : '—'}
          change={eu.change != null ? `${signed(eu.change, 2, ' п.п.')} от началото на годината` : null}
          compare={eu.base != null ? `${dmy(eu.base_period)}: ${num(eu.base, 3)}%` : null}
          rule={`🟡 от ${num(t.euribor_6m.amber, 1)}% · 🔴 от ${num(t.euribor_6m.red, 1)}%`} />
        <SignalCard title="Нови жилищни кредити" s={hl}
          value={hl.value != null ? `${num(hl.value, 1)} млн. €` : '—'}
          change={hl.change_pct == null ? null : hl.basis === '3m'
            ? `${signed(hl.change_pct, 1, '%')} за ${MONTHS[Number(hl.window_from.slice(5, 7)) - 1]}–${periodLabel(hl.window_to)} спрямо година по-рано`
            : `${signed(hl.change_pct, 1, '%')} спрямо същия месец миналата година`}
          compare={[
            hl.basis === '3m' ? `3 месеца: ${num(hl.sum_3m, 1)} срещу ${num(hl.prev_sum_3m, 1)} млн. €` : null,
            hl.basis === '3m' && hl.month_change_pct != null ? `само ${periodLabel(hl.period)}: ${signed(hl.month_change_pct, 1, '%')}` : null,
            hl.basis !== '3m' && hl.prev != null ? `${periodLabel(hl.prev_period)}: ${num(hl.prev, 1)} млн. €` : null,
            hl.rate != null ? `ср. лихва ${num(hl.rate, 2)}%` : null,
          ].filter(Boolean).join(' · ')}
          rule={`🟡 под ${minus(num(t.housing_loans.amber, 0))}% · 🔴 под ${minus(num(t.housing_loans.red, 0))}% (сбор за 3 месеца спрямо година по-рано)`} />
        <SignalCard title="Безработица България" s={un}
          value={un.value != null ? `${num(un.value, 1)}%` : '—'}
          change={un.change != null ? `${signed(un.change, 1, ' п.п.')} спрямо година по-рано` : null}
          compare={un.prev != null ? `${quarterLabel(un.prev_period)}: ${num(un.prev, 1)}%` : null}
          rule={`🟡 при ръст · 🔴 от ${num(t.unemployment.red_level, 1)}% или ръст над ${num(t.unemployment.red_yoy_change, 1)} п.п.`} />
      </div>

      {/* Доходност − лихва и нашият портфейл */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <SignalCard title="Доходност − лихва" s={sp}
          value={sp.value != null ? `${signed(sp.value, 2)} п.п.` : '—'}
          sub={sp.yield != null && sp.financing_rate != null ? `доходност ${num(sp.yield, 2)}% − лихва по нов кредит ${num(sp.financing_rate, 2)}%` : ''}
          compare={[
            sp.yield_source === 'manual' ? `доходност: ръчно въведена (${quarterLabel(sp.yield_period)})`
              : sp.yield_source === 'portfolio' ? `доходност: годишните наеми / пазарната оценка на ${sp.yield_n} наши отдадени имота` : null,
            sp.financing_source === 'market' ? `лихва: средна по нови жилищни кредити, ${periodLabel(sp.financing_period)}`
              : sp.financing_source === 'config' ? 'лихва: от market_signals.yaml' : null,
          ].filter(Boolean).join(' · ')}
          rule={`🟡 под ${num(t.spread?.amber ?? 2, 1)} п.п. · 🔴 под ${minus(num(t.spread?.red ?? 0, 1))} п.п. (кредитът струва повече, отколкото носи имотът)`}
          source="Skyrent + ЕЦБ MIR (БНБ)">
          {tr && tr.yield_change_pct != null && (
            <div className="mt-2 text-xs text-gray-700 bg-white/70 rounded-lg px-2 py-1.5">
              Цяла България (Евростат): цени на жилищата <b>{signed(tr.price_yoy, 1, '%')}</b> за година ({quarterLabel(tr.price_period)}),
              наеми <b>{signed(tr.rent_yoy, 1, '%')}</b> ({periodLabel(tr.rent_period)}) → доходността се променя с <b>{signed(tr.yield_change_pct, 1, '%')}</b> годишно.
            </div>
          )}
        </SignalCard>
        <SignalCard title="Нашият портфейл" s={pf}
          value={pf.occupancy_pct != null ? `${num(pf.occupancy_pct, 1)}% отдадени` : '—'}
          sub={pf.active != null ? `${pf.let} от ${pf.active} активни имота · наеми ${num(pf.rent_roll, 0)} € / вноски ${num(pf.debt_service, 0)} € на месец` : ''}
          change={pf.drivers?.length ? pf.drivers.join(', ') : pf.checks ? 'всички показатели са в норма' : null}
          rule="Цветът = най-лошият показател. Смяна на наемател — за последните 12 месеца."
          source="Skyrent (имоти, договори, фактури, кредити)">
          {pf.checks && (
            <ul className="mt-2 space-y-0.5 text-xs text-gray-700">
              {pf.checks.map(c => (
                <li key={c.name} className="flex justify-between gap-2">
                  <span>{COLORS[c.color]?.dot} {CHECK_LABEL[c.name]?.[0] || c.name}</span>
                  <span className="font-medium">{CHECK_LABEL[c.name]?.[1](c.value) ?? c.value}</span>
                </li>
              ))}
              {pf.relets?.n > 0 && <li className="text-gray-500">{pf.relets.n} смени на наемател за 12 месеца</li>}
              {pf.overdue?.count > 0 && <li className="text-gray-500">{pf.overdue.count} неплатени фактури за минали месеци ({num(pf.overdue.amount, 0)} €)</li>}
            </ul>
          )}
        </SignalCard>
      </div>

      {/* Графики */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
        <div className="bg-white rounded-xl shadow border border-gray-100 p-4">
          <div className="text-sm font-semibold text-gray-700 mb-2">EURIBOR 6M (%)</div>
          <ResponsiveContainer width="100%" height={240}>
            <LineChart data={charts.euribor} margin={{ top: 8, right: 44, left: -16, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#eee" />
              <XAxis dataKey="label" tick={{ fontSize: 10 }} interval="preserveStartEnd" minTickGap={24} />
              <YAxis domain={[charts.euTicks[0], charts.euTicks[charts.euTicks.length - 1]]} ticks={charts.euTicks} tick={{ fontSize: 11 }} tickFormatter={v => num(v, 1)} />
              <Tooltip formatter={v => [`${num(v, 3)}%`, 'EURIBOR 6M']} />
              <ReferenceLine y={t.euribor_6m.amber} stroke="#d97706" strokeDasharray="4 4" label={{ value: `🟡 ${num(t.euribor_6m.amber, 1)}`, fontSize: 10, position: 'right' }} />
              <ReferenceLine y={t.euribor_6m.red} stroke="#dc2626" strokeDasharray="4 4" label={{ value: `🔴 ${num(t.euribor_6m.red, 1)}`, fontSize: 10, position: 'right' }} />
              <Line type="monotone" dataKey="value" stroke="#2563eb" strokeWidth={2} dot={{ r: 2 }} />
            </LineChart>
          </ResponsiveContainer>
        </div>
        <div className="bg-white rounded-xl shadow border border-gray-100 p-4">
          <div className="text-sm font-semibold text-gray-700 mb-2">Нови жилищни кредити (млн. € на месец)</div>
          <ResponsiveContainer width="100%" height={240}>
            <BarChart data={charts.loanBars} margin={{ top: 8, right: 12, left: -16, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#eee" />
              <XAxis dataKey="month" tick={{ fontSize: 10 }} interval={0} />
              <YAxis tick={{ fontSize: 11 }} />
              <Tooltip formatter={v => v == null ? '—' : `${num(v, 1)} млн. €`} />
              <Legend wrapperStyle={{ fontSize: 12 }} />
              <Bar dataKey={String(charts.curYear - 1)} fill="#cbd5e1" />
              <Bar dataKey={String(charts.curYear)} fill="#2563eb" />
            </BarChart>
          </ResponsiveContainer>
        </div>
        <div className="bg-white rounded-xl shadow border border-gray-100 p-4">
          <div className="text-sm font-semibold text-gray-700 mb-2">Пазар на труда (%)</div>
          <div className="grid grid-cols-2 gap-2">
            {[['unemployment', 'Безработица BG', '#dc2626'], ['employment', 'Заетост София', '#16a34a']].map(([k, label, color]) => (
              <div key={k}>
                <div className="text-xs text-gray-500 text-center">{label}</div>
                <ResponsiveContainer width="100%" height={220}>
                  <BarChart data={charts.labour.filter(r => r[k] != null)} margin={{ top: 8, right: 4, left: -24, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#eee" />
                    <XAxis dataKey="q" tick={{ fontSize: 9 }} interval={0} angle={-30} textAnchor="end" height={40} />
                    <YAxis tick={{ fontSize: 10 }} allowDecimals={false} tickCount={5} domain={k === 'employment' ? [d => Math.floor(d - 3), d => Math.ceil(d + 1)] : [0, d => 2 * Math.ceil((Math.max(d, t.unemployment.red_level) + 0.5) / 2)]} />
                    <Tooltip formatter={v => [`${num(v, 1)}%`, label]} />
                    {k === 'unemployment' && <ReferenceLine y={t.unemployment.red_level} stroke="#dc2626" strokeDasharray="4 4" />}
                    <Bar dataKey={k} fill={color} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Кредити */}
      <div className="bg-white rounded-xl shadow border border-gray-100 p-4">
        <div className="text-sm font-semibold text-gray-700 mb-2">Нашите кредити — какво носи следващото преизчисляване</div>
        {data.loans.length === 0 && <div className="text-sm text-gray-500">Няма кредити в market_signals.yaml.</div>}
        {data.loans.map(l => (
          <div key={l.name} className="border-t first:border-t-0 border-gray-100 py-3 text-sm">
            <div className="font-medium text-gray-800">{l.name}</div>
            <div className="text-gray-600">
              Главница {money(l.principal_eur)} · сега {l.current_rate != null ? `${num(l.current_rate, 2)}%` : '—'} · индекс {l.index} ({l.euribor != null ? `${num(l.euribor, 3)}%` : '—'}) · следваща промяна {dmy(l.next_reset)}
            </div>
            {l.new_rate != null && (
              <div className="text-gray-800 mt-1">
                Нова лихва ≈ <b>{num(l.new_rate, 2)}%</b>
                {l.new_payment != null && <> · вноска ≈ <b>{money(l.new_payment)}</b>{l.current_payment != null && <> (сега {money(l.current_payment)}, <b>{signed(l.difference, 2, ' €')}</b> на месец)</>}</>}
              </div>
            )}
            {l.missing?.length > 0 && <div className="text-amber-700 mt-1">Не мога да сметна новата вноска — липсват: {l.missing.join(', ')}. Попълни ги в market_signals.yaml.</div>}
            {l.warning && <div className="text-red-700 mt-1">⚠ {l.warning}</div>}
          </div>
        ))}
      </div>

      {/* Ръчно въвеждане */}
      <div className="bg-white rounded-xl shadow border border-gray-100 p-4">
        <div className="text-sm font-semibold text-gray-700">Ръчна стойност</div>
        <p className="text-xs text-gray-500 mb-2">За дневния EURIBOR (ЕЦБ дава само средно за месеца), за заетостта в София (няма източник с API) и за „Пазарна наемна доходност“ — ако има такава, тя замества доходността на нашите имоти в „Доходност − лихва“. Ръчната стойност не се презаписва от автоматичното сваляне.</p>
        <form onSubmit={saveManual} className="flex flex-wrap items-end gap-2">
          <div>
            <label className="block text-xs text-gray-600 mb-1">Сигнал</label>
            <select value={form.series} onChange={e => setForm(f => ({ ...f, series: e.target.value }))} className={input}>
              {Object.entries(SERIES_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </div>
          <div>
            <label className="block text-xs text-gray-600 mb-1">Период</label>
            <input value={form.period} onChange={e => setForm(f => ({ ...f, period: e.target.value }))} placeholder={PERIOD_HINT[form.series]} className={`${input} w-36`} required />
          </div>
          <div>
            <label className="block text-xs text-gray-600 mb-1">Стойност</label>
            <input value={form.value} onChange={e => setForm(f => ({ ...f, value: e.target.value }))} inputMode="decimal" className={`${input} w-28`} required />
          </div>
          {form.series === 'housing_loans' && (
            <div>
              <label className="block text-xs text-gray-600 mb-1">Ср. лихва %</label>
              <input value={form.extra} onChange={e => setForm(f => ({ ...f, extra: e.target.value }))} inputMode="decimal" className={`${input} w-24`} />
            </div>
          )}
          <button disabled={busy} className={`${btn} bg-white text-blue-700 border-blue-300 hover:bg-blue-50`}>Запиши</button>
        </form>
        {manualRows.length > 0 && (
          <table className="mt-3 w-full text-sm">
            <thead><tr className="text-left text-xs text-gray-500"><th className="py-1">Сигнал</th><th>Период</th><th>Стойност</th><th>Въведено</th><th /></tr></thead>
            <tbody>
              {manualRows.map(r => (
                <tr key={`${r.series}|${r.period}`} className="border-t border-gray-100">
                  <td className="py-1">{SERIES_LABEL[r.series]}</td>
                  <td>{r.period}</td>
                  <td>{num(r.value, r.series === 'euribor_6m' ? 3 : 1)}{r.extra != null ? ` (${num(r.extra, 2)}%)` : ''}</td>
                  <td className="text-gray-500">{r.updated_at ? dmy(r.updated_at) : '—'}</td>
                  <td className="text-right"><button disabled={busy} onClick={() => removeManual(r.series, r.period)} className="text-red-600 hover:underline text-xs">Изтрий</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {/* Състояние на свалянето */}
      <div className="text-xs text-gray-500 space-y-0.5">
        <div>
          Автоматично: EURIBOR всеки понеделник 07:30 · кредити, цени на жилищата и наеми на 20-о число · безработица в средата на март/юни/септ./дек. · портфейлът — при всяко отваряне · напомняне 10.01 и 10.07 преди преизчисляването на кредита.
        </div>
        <div className="flex flex-wrap gap-x-4">
          {Object.keys(FETCH_LABEL).map(k => {
            const f = data.fetch?.[k]
            return (
              <span key={k}>
                {FETCH_LABEL[k]}: {!f ? 'още не е свалян' : f.ok ? `✓ ${when(f.at)}` : <span className="text-red-600">✗ {when(f.at)} — {f.error}{f.last_ok_at ? ` (последно успешно ${when(f.last_ok_at)})` : ''}</span>}
              </span>
            )
          })}
        </div>
      </div>
    </div>
  )
}
