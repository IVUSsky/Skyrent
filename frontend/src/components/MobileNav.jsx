import React from 'react'
import { groupTabs } from '../menuTabs'
import { useSheet } from '../lib/useSheet'
import { useTheme } from './ThemeProvider'
import { THEMES, THEME_ORDER } from '../theme'

/**
 * Телефонният шел (под 900px, под всяка тема): тънка лента горе, четири
 * раздела долу под палеца и „Още“ — лист с всички менюта по групи.
 * Десктопът (хедърът / Skyrent сайдбарът) не се променя. Виж ShellChrome в App.jsx.
 */

// Кои раздели стоят в долната лента — по реда на важност за работа от
// телефона (кой е платил, фактури). Липсващите (план, роля, скрити) се
// попълват със следващите налични табове.
const PRIMARY_IDS = ['dashboard', 'tenants', 'invoices', 'contracts']
const BAR_SLOTS = 4

// Кратки имена за долната лента — пълните не се побират в 1/5 от екрана
const SHORT = {
  dashboard: 'Табло', tenants: 'Наематели', invoices: 'Фактури', contracts: 'Договори',
  expenses: 'Разходи', portfolio: 'Имоти', support: 'Разговори', deeds: 'Актове',
}

export function pickBarTabs(tabs) {
  const byId = new Map(tabs.map(t => [t.id, t]))
  const out = PRIMARY_IDS.map(id => byId.get(id)).filter(Boolean)
  for (const t of tabs) {
    if (out.length >= BAR_SLOTS) break
    if (!out.includes(t) && t.tier !== 'system') out.push(t)
  }
  return out.slice(0, BAR_SLOTS)
}

function initials(name) {
  if (!name) return '·'
  return name.trim().split(/\s+/).slice(0, 2).map(p => p[0]?.toUpperCase() || '').join('') || '·'
}

// Линейни икони (24×24, currentColor) — еднакви на всеки телефон, за разлика
// от геометричните знаци, които някои Android шрифтове рисуват различно.
const ICON_PATHS = {
  dashboard: <><rect x="3.5" y="3.5" width="7" height="7" rx="1.5" /><rect x="13.5" y="3.5" width="7" height="4.5" rx="1.5" /><rect x="13.5" y="11" width="7" height="9.5" rx="1.5" /><rect x="3.5" y="13.5" width="7" height="7" rx="1.5" /></>,
  tenants: <><circle cx="9" cy="8.5" r="3.5" /><path d="M2.8 20c.6-3.4 3.1-5.5 6.2-5.5s5.6 2.1 6.2 5.5" /><path d="M16 5.3a3.3 3.3 0 0 1 0 6.4M18.2 14.8c1.6.8 2.7 2.6 3 5.2" /></>,
  invoices: <><path d="M6 3.5h9l3.5 3.5v13.5H6z" /><path d="M14.5 3.5V7.5h4" /><path d="M9 11.5h6.5M9 15h6.5M9 18h4" /></>,
  contracts: <><path d="M6 3.5h12v17H6z" /><path d="M9 8h6M9 11.5h6" /><path d="M9 17c1-1.6 1.9-1.6 2.6-.4.6 1 1.4 1 2.4-.6" /></>,
  expenses: <><rect x="3" y="6" width="18" height="13" rx="2" /><path d="M3 10h18" /><path d="M7 15h4" /></>,
  portfolio: <><path d="M4 20.5V9l8-5.5L20 9v11.5" /><path d="M9.5 20.5v-6h5v6" /></>,
  support: <><path d="M4 5.5h16v10H9l-5 4z" /></>,
  more: <><path d="M4 7h16M4 12h16M4 17h16" /></>,
}

function BarIcon({ id, glyph }) {
  const paths = ICON_PATHS[id]
  if (!paths) return <span className="sky-m-glyph" aria-hidden="true">{glyph || '◦'}</span>
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {paths}
    </svg>
  )
}

// Знакът — покрив и стълб, но с темови цветове (работи и върху светъл шел)
function Mark() {
  return (
    <svg width="22" height="22" viewBox="0 0 40 40" fill="none" aria-hidden="true">
      <path d="M6 22.5 20 8l14 14.5" stroke="var(--accent)" strokeWidth="3" strokeLinejoin="round" />
      <path d="M11 24v10h18V24" stroke="var(--shell-fg-strong)" strokeWidth="2.2" strokeLinejoin="round" />
    </svg>
  )
}

export function MobileTopBar({ title, right, onOpenMore, userName }) {
  return (
    <header className="sky-m-top">
      <a href="/?site=1" title="Към сайта" className="sky-m-mark"><Mark /></a>
      <div className="sky-m-title">{title}</div>
      <div className="sky-m-actions">
        {right}
        <button onClick={onOpenMore} className="sky-m-avatar" title="Профил и всички менюта">
          {initials(userName)}
        </button>
      </div>
    </header>
  )
}

export function MobileTabBar({ tabs, activeTab, onSelect, onOpenMore, moreOpen, labelFor, moreBadge }) {
  const bar = pickBarTabs(tabs)
  const activeInBar = bar.some(t => t.id === activeTab)
  const shortLabel = (t) => {
    const full = labelFor ? labelFor(t) : (t.name || t.label)
    if (t.id === 'invoices' && full !== (t.name || 'Фактури')) return 'Доходи'
    return SHORT[t.id] || full
  }
  return (
    <nav className="sky-m-bar" aria-label="Основни раздели">
      {bar.map(t => {
        const active = !moreOpen && t.id === activeTab
        return (
          <button key={t.id} className="sky-m-bar-btn" data-active={active ? '1' : undefined}
            aria-current={active ? 'page' : undefined} onClick={() => onSelect(t.id)}>
            <span className="sky-m-bar-ico"><BarIcon id={t.id} glyph={t.icon} /></span>
            <span className="sky-m-bar-lbl">{shortLabel(t)}</span>
          </button>
        )
      })}
      <button className="sky-m-bar-btn" data-active={(moreOpen || !activeInBar) ? '1' : undefined}
        onClick={onOpenMore} aria-haspopup="dialog" aria-expanded={moreOpen}>
        <span className="sky-m-bar-ico">
          <BarIcon id="more" />
          {moreBadge > 0 && <span className="sky-m-dot" aria-label={`${moreBadge} нови`} />}
        </span>
        <span className="sky-m-bar-lbl">Още</span>
      </button>
    </nav>
  )
}

/**
 * Листът „Още“ — всички менюта по групи (като сайдбара), плюс профил,
 * изглед, тема и изход. Бутонът „Назад“ на Android го затваря (history entry).
 */
export function MobileMoreSheet({
  open, onClose, tabs, activeTab, onSelect, labelFor,
  userName, orgLine, uiMode, onToggleUiMode, learningCount, onOpenLearning, onLogout,
}) {
  const { picked, setTheme } = useTheme()
  // „Назад“ на телефона затваря листа, вместо да напуска приложението
  const close = useSheet(open, onClose)
  const choose = (id) => { close(); onSelect(id) }

  if (!open) return null
  const groups = groupTabs(tabs)

  return (
    <div className="sky-m-sheet-wrap" role="dialog" aria-modal="true" aria-label="Всички менюта">
      <div className="sky-m-backdrop" onClick={close} />
      <div className="sky-m-sheet">
        <div className="sky-m-handle" aria-hidden="true" />
        <div className="sky-m-profile">
          <span className="sky-m-avatar sky-m-avatar-lg" aria-hidden="true">{initials(userName)}</span>
          <div style={{ minWidth: 0, flex: 1 }}>
            <div className="sky-m-profile-name">{userName || '—'}</div>
            {orgLine && <div className="sky-m-profile-meta">{orgLine}</div>}
          </div>
          <button onClick={close} className="sky-m-close" aria-label="Затвори">✕</button>
        </div>

        <div className="sky-m-sheet-body">
          {groups.map(g => (
            <section key={g.id} className="sky-m-group">
              <h3 className="sky-m-group-h">{g.title}</h3>
              <div className="sky-m-grid">
                {g.items.map(t => (
                  <button key={t.id} className="sky-m-tile" data-active={t.id === activeTab ? '1' : undefined}
                    onClick={() => choose(t.id)}>
                    <span className="sky-m-tile-ico" aria-hidden="true">{t.icon || '◦'}</span>
                    <span className="sky-m-tile-lbl">{labelFor ? labelFor(t) : (t.name || t.label)}</span>
                  </button>
                ))}
              </div>
            </section>
          ))}

          <section className="sky-m-group">
            <h3 className="sky-m-group-h">Изглед</h3>
            <div className="sky-m-seg" role="group" aria-label="Изглед на менюто">
              <button data-active={uiMode === 'simple' ? '1' : undefined}
                onClick={() => uiMode !== 'simple' && onToggleUiMode()}>Лесен</button>
              <button data-active={uiMode === 'advanced' ? '1' : undefined}
                onClick={() => uiMode !== 'advanced' && onToggleUiMode()}>Разширен</button>
            </div>
            <div className="sky-m-chips" role="group" aria-label="Тема">
              {THEME_ORDER.map(name => (
                <button key={name} className="sky-m-chip" data-active={picked === name ? '1' : undefined}
                  onClick={() => setTheme(name)}>
                  {THEMES[name]?.label || name}
                </button>
              ))}
            </div>
          </section>

          <section className="sky-m-group sky-m-links">
            <button className="sky-m-link" onClick={() => { close(); onOpenLearning() }}>
              <span>Учене от разговори</span>
              {learningCount > 0 && <span className="sky-m-count">{learningCount}</span>}
            </button>
            <a className="sky-m-link" href="/?site=1"><span>Към сайта</span></a>
            <button className="sky-m-link sky-m-logout" onClick={() => { close(); onLogout() }}>
              <span>Изход</span>
            </button>
          </section>
        </div>
      </div>
    </div>
  )
}
