import React, { useEffect, useRef, useState } from 'react'
import { apiFetch } from '../api'

// ДДС — подадените в НАП справки-декларации и дневници, сверени със Skyrent.
// Файловете се свалят от портала на НАП и се качват тук; сървърът ги проверява
// по правилата на НАП и ги сверява с фактурите, разходите и банката (/api/vat).

const dmy = s => s ? `${s.slice(8, 10)}.${s.slice(5, 7)}.${s.slice(0, 4)}` : '—'
const CUR = { EUR: '€', BGN: 'лв.' }
const money = (n, cur) => {
  if (n == null || n === '' || isNaN(n)) return '—'
  const [i, f] = Math.abs(Number(n)).toFixed(2).split('.')
  return `${Number(n) < 0 ? '−' : ''}${i.replace(/\B(?=(\d{3})+(?!\d))/g, ' ')},${f}${cur ? ' ' + (CUR[cur] || cur) : ''}`
}
const MONTHS = ['януари', 'февруари', 'март', 'април', 'май', 'юни', 'юли', 'август', 'септември', 'октомври', 'ноември', 'декември']
const monthName = p => `${MONTHS[Number(p.slice(4, 6)) - 1]} ${p.slice(0, 4)}`
const FILES = [['DEKLAR', 'Декларация'], ['PRODAGBI', 'Продажби'], ['POKUPKI', 'Покупки'], ['VIES', 'VIES']]

const SALES_STATUS = {
  ok:          ['✓ съвпада', 'text-green-700'],
  diff:        ['≠ различна сума', 'text-red-700 font-semibold'],
  only_ledger: ['няма я в Skyrent', 'text-amber-700 font-semibold'],
  other_month: ['в Skyrent е в друг месец', 'text-amber-700'],
  other:       ['друг документ', 'text-gray-500'],
}
const PURCH_STATUS = {
  ok:        ['✓ разход в Skyrent', 'text-green-700'],
  diff:      ['≠ различна сума', 'text-red-700 font-semibold'],
  bank:      ['✓ платено от фирмената сметка', 'text-green-700'],
  bank_many: ['? няколко плащания с тази сума', 'text-amber-700'],
  none:      ['няма разход или плащане', 'text-gray-500'],
  protocol:  ['протокол', 'text-gray-500'],
}
const PAYMENT = {
  paid:      (p, c) => [`✓ платено ${dmy(p.paid.date)}`, 'text-green-700'],
  not_found: (p, c) => [`⚠ ${money(p.due, c)} — няма плащане (срок ${dmy(p.deadline)})`, 'text-red-700 font-semibold'],
  offset:    () => ['приспаднат по чл. 92', 'text-gray-600'],
  refund:    (p, c) => [`за възстановяване ${money(p.refund, c)}`, 'text-blue-700'],
  nothing:   () => ['няма за внасяне', 'text-gray-500'],
  no_decl:   () => ['—', 'text-gray-400'],
}
const payLabel = (p, cur) => (p && PAYMENT[p.status] ? PAYMENT[p.status](p, cur) : ['—', 'text-gray-400'])

const btn = 'px-3 py-1.5 rounded-lg text-sm font-medium border transition-colors'
const card = 'bg-white rounded-xl shadow border border-gray-100'

function Issues({ c, kind }) {
  if (!c) return <span className="text-gray-400">—</span>
  const bad = kind === 'sales' ? (c.diff || 0) + (c.only_ledger || 0) + (c.missing || 0) : (c.diff || 0) + (c.missing || 0)
  const ok = kind === 'sales' ? (c.ok || 0) : (c.ok || 0) + (c.bank || 0)
  return (
    <span className="whitespace-nowrap">
      <span className="text-green-700">✓ {ok}</span>
      {bad > 0 && <span className="ml-2 text-red-700 font-semibold">⚠ {bad}</span>}
      {kind === 'purch' && c.none > 0 && <span className="ml-2 text-gray-500" title="Няма разход в Skyrent и не е намерено плащане">· {c.none} без следа</span>}
      {(c.other_month || c.moved) > 0 && <span className="ml-2 text-amber-700" title="В друг месец">↔ {(c.other_month || 0) + (c.moved || 0)}</span>}
    </span>
  )
}

export default function Vat({ API, role }) {
  const [year, setYear] = useState(String(new Date().getFullYear()))
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [reload, setReload] = useState(0)
  const [sel, setSel] = useState(null)
  const [detail, setDetail] = useState(null)
  const [onlyIssues, setOnlyIssues] = useState(true)
  const [uploading, setUploading] = useState(false)
  const [upResult, setUpResult] = useState(null)
  const [confirmDel, setConfirmDel] = useState(false)
  const fileRef = useRef(null)

  useEffect(() => {
    let alive = true
    setLoading(true); setError('')
    apiFetch(`${API}/api/vat/overview?year=${year}`).then(r => r.json())
      .then(d => { if (!alive) return; if (d.error) setError(d.error); else setData(d) })
      .catch(err => alive && setError(err.message))
      .finally(() => alive && setLoading(false))
    return () => { alive = false }
  }, [API, year, reload])

  useEffect(() => {
    if (!sel) { setDetail(null); return }
    let alive = true
    setConfirmDel(false)
    apiFetch(`${API}/api/vat/period/${sel}`).then(r => r.json())
      .then(d => alive && (d.error && !d.period ? setError(d.error) : setDetail(d)))
      .catch(err => alive && setError(err.message))
    return () => { alive = false }
  }, [API, sel, reload])

  const onFiles = (list) => {
    const files = [...(list || [])]
    if (!files.length) return
    const fd = new FormData()
    files.forEach(f => fd.append('files', f, f.name))
    setUploading(true); setUpResult(null); setError('')
    apiFetch(`${API}/api/vat/upload`, { method: 'POST', body: fd })
      .then(r => r.json())
      .then(d => {
        setUpResult(d)
        const okP = (d.results || []).filter(r => r.ok).map(r => r.period)
        if (okP.length) {
          const y = okP[okP.length - 1].slice(0, 4)
          if (y !== year) setYear(y)
          setSel(okP[okP.length - 1])
        }
        setReload(n => n + 1)
      })
      .catch(err => setError(err.message))
      .finally(() => { setUploading(false); if (fileRef.current) fileRef.current.value = '' })
  }

  const del = () => {
    apiFetch(`${API}/api/vat/period/${sel}`, { method: 'DELETE' }).then(r => r.json())
      .then(d => { if (d.error) setError(d.error); setSel(null); setReload(n => n + 1) })
      .catch(err => setError(err.message))
  }

  const months = data?.months || []

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-xl font-bold text-gray-800">🧾 ДДС</h2>
        <p className="text-sm text-gray-500">Подадените в НАП справки-декларации и дневници, сверени с фактурите, разходите и банката в Skyrent.</p>
      </div>

      {/* Качване */}
      <div className={`${card} p-4`}
        onDragOver={e => e.preventDefault()}
        onDrop={e => { e.preventDefault(); onFiles(e.dataTransfer.files) }}>
        <div className="flex flex-wrap items-center gap-3">
          <input ref={fileRef} type="file" multiple accept=".txt,.TXT,.zip,.csv" className="hidden" onChange={e => onFiles(e.target.files)} />
          <button disabled={uploading} onClick={() => fileRef.current?.click()}
            className={`${btn} bg-blue-600 text-white border-blue-600 hover:bg-blue-700 disabled:opacity-50`}>
            {uploading ? 'Качване…' : '⬆ Качи файловете от НАП'}
          </button>
          <span className="text-sm text-gray-500">или ги пуснете тук · TXT или ZIP · може няколко месеца наведнъж</span>
        </div>
        <div className="text-xs text-gray-500 mt-2">
          Откъде: portal.nra.bg (с КЕП) → Справка-декларация по ЗДДС → Подадени данни → за всеки месец свалете
          DEKLAR.TXT, PRODAGBI.TXT, POKUPKI.TXT (и VIES.TXT, ако има).
          {data?.issuer_vat && <> Приемат се само файлове на ДДС номер <b>{data.issuer_vat}</b>.</>}
        </div>
        {upResult && (
          <div className="mt-3 space-y-1 text-sm">
            {upResult.error && <div className="text-red-700">{upResult.error}</div>}
            {(upResult.results || []).map(r => (
              <div key={r.period} className={r.ok ? 'text-green-700' : 'text-red-700'}>
                {r.ok ? '✓' : '✗'} {monthName(r.period)}: {r.ok ? `качено (${r.added.join(', ')})` : r.error}
              </div>
            ))}
            {upResult.unknown?.length > 0 && <div className="text-gray-500">Пропуснати (не са файлове от НАП): {upResult.unknown.join(', ')}</div>}
            {upResult.orphans?.length > 0 && <div className="text-amber-700">Празни дневници без месец — качете ги заедно с декларацията: {upResult.orphans.join(', ')}</div>}
          </div>
        )}
      </div>

      {error && <div className="bg-red-50 border border-red-200 text-red-700 rounded-lg px-4 py-2 text-sm">{error}</div>}

      {/* Години */}
      <div className="flex flex-wrap items-center gap-2">
        {(data?.years || [year]).map(y => (
          <button key={y} onClick={() => { setYear(y); setSel(null) }}
            className={`${btn} ${y === year ? 'bg-blue-600 text-white border-blue-600' : 'bg-white text-gray-700 border-gray-300 hover:bg-gray-50'}`}>{y}</button>
        ))}
        {year < '2026' && <span className="text-xs text-gray-500">До 2025 г. декларациите и фактурите са в лева.</span>}
        {loading && <span className="text-sm text-gray-500">Зареждане…</span>}
      </div>

      {/* Месеците */}
      <div className={`${card} overflow-x-auto`}>
        <table className="w-full text-sm">
          <thead className="bg-gray-50 text-gray-600 text-xs">
            <tr>
              <th className="text-left px-3 py-2">Месец</th>
              <th className="text-right px-3 py-2">ДДС продажби<br /><span className="font-normal">декларация · Skyrent</span></th>
              <th className="text-right px-3 py-2">Данъчен кредит</th>
              <th className="text-right px-3 py-2">За внасяне</th>
              <th className="text-left px-3 py-2">Плащане</th>
              <th className="text-left px-3 py-2">Продажби</th>
              <th className="text-left px-3 py-2">Покупки</th>
            </tr>
          </thead>
          <tbody>
            {months.map(m => {
              const c = m.currency
              const d = m.decl
              const salesDiff = d && Math.abs(d.sales_vat - m.skyrent.vat) > 0.02
              const [pl, pc] = payLabel(m.payment, c)
              return (
                <tr key={m.period} onClick={() => setSel(m.period === sel ? null : m.period)}
                  className={`border-t border-gray-100 cursor-pointer ${m.period === sel ? 'bg-blue-50' : 'hover:bg-gray-50'}`}>
                  <td className="px-3 py-2 whitespace-nowrap font-medium text-gray-800">
                    {monthName(m.period)}
                    {!m.uploaded && <div className="text-xs font-normal text-gray-400">не е качено</div>}
                    {m.uploaded && m.files.length < 3 && <div className="text-xs font-normal text-amber-700">само {m.files.map(f => (FILES.find(x => x[0] === f) || [f, f])[1]).join(', ')}</div>}
                    {m.error && <div className="text-xs font-normal text-red-700">{m.error}</div>}
                  </td>
                  <td className="px-3 py-2 text-right whitespace-nowrap">
                    <span className={salesDiff ? 'text-red-700 font-semibold' : ''}>{d ? money(d.sales_vat, c) : '—'}</span>
                    <div className="text-xs text-gray-500">{money(m.skyrent.vat, c)}</div>
                  </td>
                  <td className="px-3 py-2 text-right whitespace-nowrap">{d ? money(d.credit, c) : '—'}</td>
                  <td className="px-3 py-2 text-right whitespace-nowrap font-medium">
                    {d ? (d.refund > 0 ? <span className="text-blue-700">−{money(d.refund, c)}</span> : money(d.payable, c)) : '—'}
                  </td>
                  <td className={`px-3 py-2 ${pc}`}>{m.uploaded ? pl : ''}</td>
                  <td className="px-3 py-2"><Issues c={m.sales} kind="sales" /></td>
                  <td className="px-3 py-2"><Issues c={m.purch} kind="purch" /></td>
                </tr>
              )
            })}
            {!months.length && !loading && (
              <tr><td colSpan={7} className="px-3 py-4 text-gray-500">Няма месеци за {year}.</td></tr>
            )}
          </tbody>
        </table>
      </div>

      {sel && detail && <Detail d={detail} onlyIssues={onlyIssues} setOnlyIssues={setOnlyIssues}
        isAdmin={role === 'admin'} confirmDel={confirmDel} setConfirmDel={setConfirmDel} onDelete={del} />}
    </div>
  )
}

function Detail({ d, onlyIssues, setOnlyIssues, isAdmin, confirmDel, setConfirmDel, onDelete }) {
  const c = d.currency
  if (!d.uploaded) {
    return (
      <div className={`${card} p-4 text-sm text-gray-600`}>
        <div className="font-semibold text-gray-800 mb-1">{monthName(d.period)}</div>
        Файловете от НАП не са качени. По фактурите в Skyrent ДДС е <b>{money(d.skyrent.vat, c)}</b> ({d.skyrent.count} документа).
      </div>
    )
  }
  const D = d.decl
  const [pl, pc] = payLabel(d.payment, c)
  const cell = (label, v, strong) => (
    <div className="flex justify-between gap-4 py-0.5">
      <span className="text-gray-600">{label}</span>
      <span className={strong ? 'font-semibold text-gray-900' : 'text-gray-800'}>{money(v, c)}</span>
    </div>
  )
  const salesRows = (d.sales?.rows || []).filter(r => !onlyIssues || !['ok', 'other'].includes(r.status))
  const purchRows = (d.purch?.rows || []).filter(r => !onlyIssues || !['ok', 'bank', 'protocol'].includes(r.status))

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="text-lg font-bold text-gray-800">{monthName(d.period)}</h3>
        <span className="text-xs text-gray-500">
          качено {d.meta?.uploaded_at ? dmy(d.meta.uploaded_at.slice(0, 10)) : ''}{d.meta?.uploaded_by ? ` от ${d.meta.uploaded_by}` : ''}
          {' · '}{(d.meta?.files || []).map(f => (FILES.find(x => x[0] === f) || [f, f])[1]).join(', ')}
        </span>
        <label className="ml-auto flex items-center gap-2 text-sm text-gray-700">
          <input type="checkbox" checked={onlyIssues} onChange={e => setOnlyIssues(e.target.checked)} />
          Само това, което иска внимание
        </label>
        {isAdmin && (confirmDel
          ? <span className="text-sm">Махни качените файлове за месеца?{' '}
              <button onClick={onDelete} className={`${btn} bg-red-600 text-white border-red-600`}>Да</button>{' '}
              <button onClick={() => setConfirmDel(false)} className={`${btn} bg-white border-gray-300`}>Не</button></span>
          : <button onClick={() => setConfirmDel(true)} className={`${btn} bg-white text-gray-600 border-gray-300 hover:bg-gray-50`}>Махни файловете</button>)}
      </div>

      {d.error && <div className="bg-red-50 border border-red-200 text-red-700 rounded-lg px-4 py-2 text-sm">{d.error}</div>}

      {D && (
        <div className="grid md:grid-cols-3 gap-4 text-sm">
          <div className={`${card} p-4`}>
            <div className="font-semibold text-gray-700 mb-2">Продажби (раздел А)</div>
            {cell('Данъчна основа [01-01]', D.sales_base)}
            {cell('ДДС [01-20]', D.sales_vat, true)}
            {D.exempt > 0 && cell('Освободени [01-19]', D.exempt)}
            {D.base0 > 0 && cell('С 0 % [01-14..16]', D.base0)}
            <div className="border-t border-gray-100 mt-2 pt-2 text-xs text-gray-500">
              По фактурите в Skyrent: {money(d.skyrent.base, c)} основа, {money(d.skyrent.vat, c)} ДДС
            </div>
          </div>
          <div className={`${card} p-4`}>
            <div className="font-semibold text-gray-700 mb-2">Покупки (раздел Б)</div>
            {cell('Основа с пълен кредит [01-31]', D.purch_base_full)}
            {cell('ДДС пълен кредит [01-41]', D.purch_vat_full)}
            {D.purch_vat_part > 0 && cell(`Частичен кредит [01-42] · коеф. ${D.coef}`, D.purch_vat_part)}
            {D.purch_no_credit > 0 && cell('Без право на кредит [01-30]', D.purch_no_credit)}
            {cell('Общо данъчен кредит [01-40]', D.credit, true)}
          </div>
          <div className={`${card} p-4`}>
            <div className="font-semibold text-gray-700 mb-2">Резултат (раздел В)</div>
            {D.refund > 0 ? cell('За възстановяване [01-60]', D.refund, true) : cell('За внасяне [01-50]', D.payable, true)}
            {D.offset > 0 && cell('Приспаднат по чл. 92 [01-70]', D.offset)}
            {D.paid > 0 && cell('Внесен [01-71]', D.paid)}
            <div className={`mt-2 ${pc}`}>{pl}</div>
            {d.payment?.paid && <div className="text-xs text-gray-500">{d.payment.paid.who} · {d.payment.paid.text}</div>}
            <div className="text-xs text-gray-400 mt-2">{D.vat_id} · подал: {D.filer}</div>
          </div>
        </div>
      )}

      {d.sales && (
        <Section title="Дневник на продажбите" counts={d.sales.counts}>
          {d.sales.missing.length > 0 && (
            <div className="px-3 py-2 bg-red-50 text-sm text-red-800 border-b border-red-100">
              <b>В Skyrent, но ги няма в дневника за месеца:</b>
              {d.sales.missing.map(m => (
                <div key={m.id}>№ {m.number} от {dmy(m.date)} · {m.recipient} · {m.property} · основа {money(m.base, c)}, ДДС {money(m.vat, c)}
                  {m.in_period && <span className="text-amber-800"> — подадена в {monthName(m.in_period)}</span>}</div>
              ))}
            </div>
          )}
          <Table rows={salesRows} c={c} status={SALES_STATUS} empty={onlyIssues ? 'Всички документи съвпадат със Skyrent.' : 'Дневникът е празен.'}
            skyCol={r => r.sky && <>{r.sky.recipient}{r.sky.property && ` · ${r.sky.property}`}{r.status !== 'ok' && <> · {money(r.sky.base, c)} / {money(r.sky.vat, c)}</>}{r.status === 'other_month' && <> · {dmy(r.sky.date)}</>}</>} />
        </Section>
      )}

      {d.purch && (
        <Section title="Дневник на покупките" counts={d.purch.counts}>
          {d.purch.missing.length > 0 && (
            <div className="px-3 py-2 bg-amber-50 text-sm text-amber-900 border-b border-amber-100">
              <b>Разходни фактури с ДДС в Skyrent, които ги няма в дневника (неползван данъчен кредит?):</b>
              {d.purch.missing.map(m => (
                <div key={m.id}>№ {m.number || 'без номер'} от {dmy(m.date)} · {m.supplier} · ДДС {money(m.vat, c)}
                  {m.in_period && <span> — в дневника за {monthName(m.in_period)}</span>}</div>
              ))}
            </div>
          )}
          <Table rows={purchRows} c={c} status={PURCH_STATUS} empty={onlyIssues ? 'Всички документи имат разход или плащане в Skyrent.' : 'Дневникът е празен.'}
            skyCol={r => <>
              {r.sky && <>{r.sky.supplier || `разход #${r.sky.id}`}{r.status === 'diff' && <> · {money(r.sky.total, c)}</>}</>}
              {r.bank && <span className="text-gray-500">{r.sky ? ' · ' : ''}{dmy(r.bank.date)} {r.bank.who}</span>}
            </>} />
        </Section>
      )}

      {d.vies && <div className="text-sm text-gray-600">VIES: {d.vies.rows} реда, {money(d.vies.total, c)}</div>}
    </div>
  )
}

function Section({ title, counts, children }) {
  return (
    <div className={`${card} overflow-hidden`}>
      <div className="px-3 py-2 bg-gray-50 border-b border-gray-100 flex flex-wrap items-center gap-3 text-sm">
        <span className="font-semibold text-gray-700">{title}</span>
        <span className="text-gray-500">{counts.total} документа</span>
      </div>
      {children}
    </div>
  )
}

function Table({ rows, c, status, empty, skyCol }) {
  if (!rows.length) return <div className="px-3 py-3 text-sm text-gray-500">{empty}</div>
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="text-gray-500 text-xs">
          <tr>
            <th className="text-left px-3 py-1.5">№</th>
            <th className="text-left px-3 py-1.5">Дата</th>
            <th className="text-left px-3 py-1.5">Контрагент</th>
            <th className="text-right px-3 py-1.5">Основа</th>
            <th className="text-right px-3 py-1.5">ДДС</th>
            <th className="text-left px-3 py-1.5">Сверка</th>
            <th className="text-left px-3 py-1.5">В Skyrent</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(r => {
            const [label, cls] = status[r.status] || [r.status, '']
            return (
              <tr key={r.n + '-' + r.number} className="border-t border-gray-100 align-top">
                <td className="px-3 py-1.5 whitespace-nowrap">{r.number}{r.type !== '01' && <div className="text-xs text-gray-500">{r.type_label}</div>}</td>
                <td className="px-3 py-1.5 whitespace-nowrap">{dmy(r.date)}</td>
                <td className="px-3 py-1.5">{r.cp_name}<div className="text-xs text-gray-400">{r.cp_id}</div></td>
                <td className="px-3 py-1.5 text-right whitespace-nowrap">{money(r.base, c)}</td>
                <td className="px-3 py-1.5 text-right whitespace-nowrap">{money(r.vat, c)}</td>
                <td className={`px-3 py-1.5 ${cls}`}>{label}</td>
                <td className="px-3 py-1.5 text-gray-600">{skyCol(r)}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
