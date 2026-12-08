import React, { useState } from 'react'

// Сгъваем раздел САМО на телефон (под 900px). На по-широк екран заглавната
// лента не се показва и съдържанието е винаги видимо — десктопът не се променя.
// Отворено/затворено се помни за всеки раздел (localStorage, ако е достъпен).
const KEY = (id) => `skyrent_fold_${id}`

function readOpen(id, def) {
  try {
    const v = localStorage.getItem(KEY(id))
    return v == null ? def : v === '1'
  } catch { return def }
}

export default function MobileFold({ id, title, summary, summaryTone, defaultOpen = false, children }) {
  const [open, setOpen] = useState(() => readOpen(id, defaultOpen))
  const toggle = () => setOpen(o => {
    const n = !o
    try { localStorage.setItem(KEY(id), n ? '1' : '0') } catch {}
    return n
  })
  return (
    <div className={`sky-fold${open ? ' is-open' : ''}`}>
      <button type="button" className="sky-fold-head min-[900px]:hidden" aria-expanded={open} onClick={toggle}>
        <span className="sky-fold-title">{title}</span>
        {summary != null && summary !== '' && (
          <span className={`sky-fold-sum${summaryTone ? ` is-${summaryTone}` : ''}`}>{summary}</span>
        )}
        <svg className="sky-fold-chev" width="18" height="18" viewBox="0 0 24 24" fill="none"
          stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M6 9l6 6 6-6" />
        </svg>
      </button>
      <div className={open ? undefined : 'max-[899px]:hidden'}>{children}</div>
    </div>
  )
}
