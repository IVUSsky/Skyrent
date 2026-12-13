import React, { useState, useEffect, lazy, Suspense } from 'react'
import Login from './components/Login'
import LandingPage from './components/LandingPage'
import PublicListing from './components/PublicListing'
import Catalog from './components/Catalog'
import RentTaxCalculator from './components/RentTaxCalculator'
import RentalContractGenerator from './components/RentalContractGenerator'
import NotificationBell from './components/NotificationBell'
import Onboarding from './components/Onboarding'
import TaxSeasonReminder from './components/TaxSeasonReminder'
import SetupWizard from './components/SetupWizard'
import { ThemeProvider, useTheme } from './components/ThemeProvider'
import ThemePicker from './components/ThemePicker'
import Sidebar from './components/Sidebar'
import { MobileTopBar, MobileTabBar, MobileMoreSheet } from './components/MobileNav'
import ErrorBoundary from './components/ErrorBoundary'
import { ALL_TABS, ORG1_ONLY_TABS, SIMPLE_TIERS, planAllowsTier, planAllowsCapability } from './menuTabs'
import { apiFetch } from './api'

// Lazy-loaded tabs — намалява initial bundle (само избраното се сваля)
const Portfolio      = lazy(() => import('./components/Portfolio'))
const Deeds          = lazy(() => import('./components/Deeds'))
const Owners         = lazy(() => import('./components/Owners'))
const Chl50Report    = lazy(() => import('./components/Chl50Report'))
const List           = lazy(() => import('./components/List'))
const Dashboard      = lazy(() => import('./components/Dashboard'))
const InvestorView   = lazy(() => import('./components/InvestorView'))
const AnnualReport   = lazy(() => import('./components/AnnualReport'))
const Accounting     = lazy(() => import('./components/Accounting'))
const Vat            = lazy(() => import('./components/Vat'))
const MarketSignals  = lazy(() => import('./components/MarketSignals'))
const Loans          = lazy(() => import('./components/Loans'))
const History        = lazy(() => import('./components/History'))
const Import         = lazy(() => import('./components/Import'))
const Tenants        = lazy(() => import('./components/Tenants'))
const Invoices       = lazy(() => import('./components/Invoices'))
const Contracts      = lazy(() => import('./components/Contracts'))
const Settings       = lazy(() => import('./components/Settings'))
const Expenses       = lazy(() => import('./components/Expenses'))
const Smart          = lazy(() => import('./components/Smart'))
const AccessChips    = lazy(() => import('./components/AccessChips'))
const Investments    = lazy(() => import('./components/Investments'))
const PersonalBudget = lazy(() => import('./components/PersonalBudget'))
const Addons         = lazy(() => import('./components/Addons'))
const Support        = lazy(() => import('./components/Support'))
const Contacts       = lazy(() => import('./components/Contacts'))
const Legal          = lazy(() => import('./components/Legal'))
const Remonti        = lazy(() => import('./components/Remonti'))
const Blog           = lazy(() => import('./components/Blog'))
const SeoPrograma    = lazy(() => import('./components/SeoPrograma'))
const BlogSravnenie  = lazy(() => import('./components/BlogSravnenie'))
const Internet       = lazy(() => import('./components/Internet'))
const TenantApp      = lazy(() => import('./components/TenantApp'))
const ChatLearning   = lazy(() => import('./components/ChatLearning'))
const Integrity      = lazy(() => import('./components/Integrity'))
const Billing        = lazy(() => import('./components/Billing'))
const Platform       = lazy(() => import('./components/Platform'))

const TabFallback = () => (
  <div className="flex items-center justify-center py-20 text-gray-400">
    <svg className="animate-spin h-6 w-6 mr-3" fill="none" viewBox="0 0 24 24">
      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"/>
      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z"/>
    </svg>
    Зарежда таб...
  </div>
)

// Ширина на съдържанието (хедър, обявления, основна част — трите са подравнени).
// До 1600px екран: както винаги, до 1280px. На широк монитор (1920, 2560) 1280px
// оставяше по 300–600px празно отстрани → там до 92% от екрана, но не над 2000px.
const SHELL_W = 'max-w-7xl min-[1600px]:max-w-[min(2000px,92vw)] mx-auto px-4 min-[1600px]:px-6'

// Шеловете. Под темата `skyrent` (и само от 900px нагоре) менюто слиза
// отляво като групиран сайдбар; всяка друга тема от 900px нагоре
// запазва историческия хоризонтален хедър непроменен. Превключва се от
// ThemePicker-а, така че цялата нова визия е opt-in и обратима с един клик.
// Под 900px (телефон, таблет в портрет) — под ВСЯКА тема — телефонният шел:
// тънка лента горе + долна лента с разделите + лист „Още“ (components/MobileNav).
function ShellChrome({ sidebar, header, topbar, mobileTop, mobileNav, children }) {
  const { effective } = useTheme()
  const [wide, setWide] = useState(() => window.matchMedia('(min-width: 900px)').matches)

  useEffect(() => {
    const mq = window.matchMedia('(min-width: 900px)')
    const onChange = e => setWide(e.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])

  if (!wide && mobileTop) {
    return (
      <div className="sky-m-shell min-h-screen" style={{ background: 'var(--page-bg)' }}>
        {mobileTop}
        {children}
        {mobileNav}
      </div>
    )
  }

  if (effective === 'skyrent' && wide) {
    return (
      <div className="sky-d-shell flex min-h-screen" style={{ background: 'var(--page-bg)' }}>
        {sidebar}
        <div className="sky-content flex-1 min-w-0 flex flex-col">
          {topbar}
          {children}
        </div>
      </div>
    )
  }
  return (
    <div className="sky-d-shell min-h-screen" style={{ background: 'var(--page-bg)' }}>
      {header}
      {children}
    </div>
  )
}

const API = import.meta.env.VITE_API_URL || ''

// Име на плана под профила в сайдбара. Каноничните са basic/pro/agency;
// starter/business са legacy ключове (виж backend/lib/plans.js).
const PLAN_LABELS = {
  basic: 'Basic', starter: 'Basic',
  pro: 'Pro', trial: 'Пробен',
  agency: 'Agency', business: 'Agency',
}

// Тялото на JWT е base64url (- и _ вместо + и /). Обикновеният atob() се
// чупи на тях и ролята падаше на "broker" при някои потребителски имена.
function jwtPayload(token) {
  return JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')))
}

function parseRole() {
  try {
    const token = localStorage.getItem('skyrent_token')
    if (!token) return null
    const payload = jwtPayload(token)
    return payload.role || 'broker'
  } catch { return 'broker' }
}

// Org от JWT (multi-tenant). Стар token без claim → org 1.
function parseOrgId() {
  try {
    const token = localStorage.getItem('skyrent_token')
    if (!token) return 1
    const payload = jwtPayload(token)
    return Number(payload.organization_id) || 1
  } catch { return 1 }
}

function getInitialUiMode() {
  const saved = localStorage.getItem('skyrent_ui_mode')
  if (saved === 'simple' || saved === 'advanced') return saved
  return parseOrgId() === 1 ? 'advanced' : 'simple' // org 1 (моят акаунт) → пълно меню
}

function parseIsSuper() {
  try {
    const token = localStorage.getItem('skyrent_token')
    if (!token) return false
    return !!jwtPayload(token).is_superadmin
  } catch { return false }
}

// Платформени оферти/новини банер (Phase 5) — за org admins.
function AnnouncementBar({ API }) {
  const [items, setItems] = useState([])
  const [sent, setSent] = useState({})
  useEffect(() => {
    apiFetch(`${API}/api/announcements`).then(r => r.json())
      .then(d => setItems(Array.isArray(d) ? d : [])).catch(() => {})
  }, [])
  const dismiss = (id) => {
    setItems(prev => prev.filter(x => x.id !== id))
    apiFetch(`${API}/api/announcements/${id}/dismiss`, { method: 'POST' }).catch(() => {})
  }
  const interest = (id) => {
    setSent(s => ({ ...s, [id]: true }))
    apiFetch(`${API}/api/announcements/${id}/interest`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}),
    }).catch(() => {})
  }
  if (!items.length) return null
  const ICON = { news: '📢', offer: '🎁', service: '🏠' }
  return (
    <div className={`${SHELL_W} pt-3 space-y-2`}>
      {items.map(a => (
        <div key={a.id} className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 flex items-center justify-between gap-3 flex-wrap">
          <div className="min-w-0">
            <span className="font-medium text-amber-900">{ICON[a.type] || '📢'} {a.title}</span>
            <span className="text-amber-800 text-sm ml-2">{a.body}</span>
          </div>
          <div className="flex gap-2 shrink-0 items-center">
            {a.cta_label && (sent[a.id]
              ? <span className="text-green-700 text-sm font-medium">✓ Ще се свържем с теб</span>
              : <button onClick={() => interest(a.id)}
                  className="px-3 py-1 bg-amber-600 text-white rounded-lg text-sm font-medium hover:bg-amber-700">{a.cta_label}</button>)}
            <button onClick={() => dismiss(a.id)} className="text-amber-400 hover:text-amber-600 px-1" title="Скрий">✕</button>
          </div>
        </div>
      ))}
    </div>
  )
}

// Последният отворен раздел — приложението (особено от телефона) се отваря
// там, където си бил, а не винаги на „Фактури“.
const LAST_TAB_KEY = 'skyrent_last_tab'
function getInitialTab() {
  try { return localStorage.getItem(LAST_TAB_KEY) || 'invoices' } catch { return 'invoices' }
}

export default function App() {
  const [activeTab, setActiveTabRaw]    = useState(getInitialTab)
  const setActiveTab = (tab) => {
    setActiveTabRaw(tab)
    try { if (tab) localStorage.setItem(LAST_TAB_KEY, tab) } catch { /* private mode */ }
  }
  const [moreOpen, setMoreOpen]         = useState(false) // телефон: листът „Още“
  const [authenticated, setAuthenticated] = useState(!!localStorage.getItem('skyrent_token'))
  const [showLogin, setShowLogin]         = useState(false)
  const [sessionExpired, setSessionExpired] = useState(false) // банер „Сесията изтече“ във входа
  const [role, setRole]                 = useState(parseRole)
  const [userName, setUserName]         = useState(localStorage.getItem('skyrent_name') || '')
  const [mustChangePwd, setMustChangePwd] = useState(localStorage.getItem('skyrent_must_change_pwd') === '1')
  const [learningCount, setLearningCount] = useState(0)
  const [showLearning, setShowLearning]   = useState(false)
  const [uiMode, setUiMode]               = useState(getInitialUiMode)
  const [orgPlan, setOrgPlan]             = useState(null)   // план на org-а (за gating)
  const [orgPlatform, setOrgPlatform]     = useState(false)  // org 1 → без gating
  const [orgCaps, setOrgCaps]             = useState(null)   // възможности на плана (capability gating)
  const [hiddenMenus, setHiddenMenus]     = useState([])     // собственик-скрити менюта (settings.menu_hidden)
  const toggleUiMode = () => setUiMode(m => {
    const next = m === 'simple' ? 'advanced' : 'simple'
    localStorage.setItem('skyrent_ui_mode', next)
    return next
  })

  // Навигация, която гарантира че целевият таб е видим: ако е скрит в Лесен
  // режим (tier ≠ core/system) → авто-превключва на Разширен. Иначе onboarding
  // бутони към 'portfolio' и др. „не реагират" (табът липсва от менюто).
  const navigateTo = (tab) => {
    const t = ALL_TABS.find(x => x.id === tab)
    if (t && !SIMPLE_TIERS.has(t.tier)) {
      setUiMode('advanced'); localStorage.setItem('skyrent_ui_mode', 'advanced')
    }
    setActiveTab(tab)
  }

  // 402 (изтекъл trial / спрян абонамент) → отвори таб Абонамент
  useEffect(() => {
    const h = () => setActiveTab('billing')
    window.addEventListener('skyrent:billing-required', h)
    return () => window.removeEventListener('skyrent:billing-required', h)
  }, [])

  // White-label (Phase 4): бранд от org settings.issuer (име + опц. лого).
  // Org 1 (Sky Capital) пада на вграденото лого; нови организации виждат своето.
  const [brand, setBrand] = useState(null) // { name, logo? }
  // Физическо лице (без ДДС) → скрий издаване на фактури; покажи само данъчна справка.
  const [entityInfo, setEntityInfo] = useState({ individual: false, vat: false })
  useEffect(() => {
    if (!authenticated || role === 'tenant') return
    apiFetch(`${API}/api/settings`).then(r => r.json())
      .then(s => {
        if (s?.issuer?.name) setBrand({ name: s.issuer.name, logo: s.issuer.logo || null })
        setEntityInfo({ individual: s?.entity_type === 'individual', vat: Number(s?.issuer?.vat_rate) > 0 })
        // менюта, скрити от собственика (JSON масив от tab id-та)
        try { setHiddenMenus(Array.isArray(s?.menu_hidden) ? s.menu_hidden : JSON.parse(s?.menu_hidden || '[]')) }
        catch { setHiddenMenus([]) }
      })
      .catch(() => {})
    // план на org-а → план-гейтинг на менютата (счетоводителят няма достъп до абонамента)
    if (role === 'accountant') return
    apiFetch(`${API}/api/billing`).then(r => r.json())
      .then(b => { setOrgPlan(b?.plan || null); setOrgPlatform(!!b?.platform); setOrgCaps(Array.isArray(b?.capabilities) ? b.capabilities : null) })
      .catch(() => {})
  }, [authenticated, role])

  // Слушай за промени в скритите менюта от Settings (без презареждане)
  useEffect(() => {
    const h = (e) => setHiddenMenus(Array.isArray(e.detail) ? e.detail : [])
    window.addEventListener('skyrent:menus-changed', h)
    return () => window.removeEventListener('skyrent:menus-changed', h)
  }, [])

  // Навигация между табове от вътрешни компоненти (onboarding карти и др.)
  useEffect(() => {
    const h = (e) => { if (e.detail) setActiveTab(e.detail) }
    window.addEventListener('skyrent:navigate', h)
    return () => window.removeEventListener('skyrent:navigate', h)
  }, [])

  const refreshLearningCount = () => {
    if (!authenticated || role === 'tenant' || role === 'accountant') return
    apiFetch(`${API}/api/chat-learning/pending-count`)
      .then(r => r.json())
      .then(d => setLearningCount(Number(d?.count) || 0))
      .catch(() => {})
  }

  useEffect(() => {
    refreshLearningCount()
    if (!authenticated || role === 'tenant' || role === 'accountant') return
    const id = setInterval(refreshLearningCount, 5 * 60 * 1000)
    return () => clearInterval(id)
  }, [authenticated, role])

  const handleLogin = (data) => {
    if (data?.role) {
      setRole(data.role)
      localStorage.setItem('skyrent_name', data.name || '')
      setUserName(data.name || '')
    }
    if (data?.must_change_password) {
      localStorage.setItem('skyrent_must_change_pwd', '1')
      setMustChangePwd(true)
    } else {
      localStorage.removeItem('skyrent_must_change_pwd')
      setMustChangePwd(false)
    }
    setSessionExpired(false)
    setAuthenticated(true)
    setActiveTab(data?.role === 'admin' ? 'dashboard' : data?.role === 'accountant' ? 'invoices' : 'contracts')
  }

  const handleLogout = () => {
    localStorage.removeItem('skyrent_token')
    localStorage.removeItem('skyrent_name')
    localStorage.removeItem('skyrent_must_change_pwd')
    setAuthenticated(false)
    setRole(null)
    setMustChangePwd(false)
  }

  // Изтекла сесия (apiFetch видя сесиен 401) → изход и направо формата за
  // вход с обяснение. Не на маркетинговата страница: наемател, отворил
  // портала в браузъра (без ?app=1), иначе попада там и не разбира защо.
  // Срокът НЕ се проверява по `exp` в браузъра — грешен часовник на телефона
  // би изхвърлял човека при всяко отваряне. Сървърът решава.
  useEffect(() => {
    const h = () => { handleLogout(); setShowLogin(true); setSessionExpired(true) }
    window.addEventListener('skyrent:auth-expired', h)
    return () => window.removeEventListener('skyrent:auth-expired', h)
  }, [])

  // Публичен каталог/обяви — достъпни без login, преди всичко друго.
  // /imoti → каталог; /obiava/<org>-<id> → обява; ?listing= (backward-compat).
  const pubPath = window.location.pathname
  if (pubPath === '/imoti' || pubPath.startsWith('/imoti/')) return <Catalog API={API} />
  const obiava = pubPath.match(/^\/obiava\/([\w-]+)/)
  if (obiava) return <PublicListing param={obiava[1]} API={API} />
  const listingParam = new URLSearchParams(window.location.search).get('listing')
  if (listingParam) return <PublicListing param={listingParam} API={API} />
  // SEO инструменти (публични, без login)
  if (pubPath === '/kalkulator-naem') return <RentTaxCalculator />
  if (pubPath === '/dogovor-naem') return <RentalContractGenerator API={API} />
  // Правни документи (публични)
  if (pubPath === '/usloviya')      return <Legal which="terms" />
  if (pubPath === '/poveritelnost') return <Legal which="privacy" />
  // Довършителни работи до ключ (Sky Capital услуга)
  if (pubPath === '/remonti')       return <Remonti API={API} />
  // Блог (публични статии)
  if (pubPath === '/blog')          return <Blog />
  if (pubPath === '/blog/sravnenie-softuer-naemi') return <BlogSravnenie />
  // SEO страница — програма за управление на имоти
  if (pubPath === '/programa-za-upravlenie-na-imoti') return <SeoPrograma />
  // /?site=1 — показва публичния сайт (landing) дори когато си логнат;
  // „Вход" от него връща към приложението / login формата.
  if (new URLSearchParams(window.location.search).has('site')) {
    return <LandingPage onEnter={() => { window.history.replaceState(null, '', '/'); setShowLogin(true) }} />
  }

  if (!authenticated) {
    // Пуснато от инсталираното приложение (?app=1 от manifest start_url) →
    // направо вход. Иначе наемателят отваря иконата си и попада на
    // маркетинговата страница, вместо да го пита за парола.
    const fromApp = new URLSearchParams(window.location.search).has('app')
    return (showLogin || fromApp)
      ? <Login API={API} sessionExpired={sessionExpired} onLogin={handleLogin} onBack={() => {
          // В режим „приложение“ адресът носи ?app=1 — махаме го, иначе
          // „Назад“ връща пак формата за вход и изходът е заключен.
          if (fromApp) window.history.replaceState(null, '', '/')
          setShowLogin(false)
          setSessionExpired(false)
        }} />
      : <LandingPage onEnter={() => setShowLogin(true)} />
  }

  if (role === 'tenant') {
    return (
      <ErrorBoundary resetKey="tenant">
        <Suspense fallback={<TabFallback/>}>
          <TenantApp userName={userName} onLogout={handleLogout} mustChangePassword={mustChangePwd} />
        </Suspense>
      </ErrorBoundary>
    )
  }

  const orgId = parseOrgId()
  const isSuper = parseIsSuper()
  const tabs = [
    ...ALL_TABS.filter(t => t.roles.includes(role)
      && (orgId === 1 || !ORG1_ONLY_TABS.has(t.id))         // org-1-only интеграции
      && planAllowsTier(orgPlan, orgPlatform, t.tier)        // план-гейтинг (starter без advanced)
      && planAllowsCapability(orgCaps, orgPlatform, t)        // capability-гейтинг (план без функцията)
      && (t.tier === 'system' || !hiddenMenus.includes(t.id)) // собственик-скрити (без системните)
      && (uiMode === 'advanced' || SIMPLE_TIERS.has(t.tier) || role === 'broker' || role === 'accountant')), // Лесен/Разширен (брокер и счетоводител виждат табовете си винаги)
    ...(isSuper ? [{ id: 'platform', label: '🛸 Платформа', roles: ['admin'], tier: 'system', group: 'system', icon: '◪', name: 'Платформа' }] : []),
  ]

  // Ensure activeTab is valid for this role
  const validTab = tabs.find(t => t.id === activeTab) ? activeTab : tabs[0]?.id

  // Чисто име за сайдбара (без емоджи), със същото изключение за физически лица
  const sidebarLabel = (tab) =>
    tab.id === 'invoices' && entityInfo.individual && !entityInfo.vat
      ? 'Доходи и данък'
      : (tab.name || tab.label)

  const notifyNavigate = (link) => {
    if (link?.startsWith('tickets/')) setActiveTab('support')
    else if (link === 'addons') setActiveTab('addons')
    else if (link === 'invoices') setActiveTab('invoices')
  }

  // Телефон: смяна на раздел от долната лента/„Още“ → нагоре в началото.
  // Повторно натискане на текущия раздел също връща най-горе.
  const mobileSelect = (id) => {
    setActiveTab(id)
    try { window.scrollTo({ top: 0, behavior: id === validTab ? 'smooth' : 'auto' }) } catch { window.scrollTo(0, 0) }
  }
  const activeTabObj = tabs.find(t => t.id === validTab)
  const learningButton = learningCount > 0 && (
    <button
      onClick={() => setShowLearning(true)}
      title="Учене от разговори (предложения от AI асистента)"
      className="relative px-2 py-1 rounded text-base"
      style={{ color: 'var(--shell-fg)' }}
    >
      🎓
      <span className="absolute -top-1 -right-1 bg-red-500 text-white text-[10px] font-bold rounded-full min-w-[16px] h-[16px] px-1 flex items-center justify-center">
        {learningCount}
      </span>
    </button>
  )

  return (
    <ThemeProvider activeTab={validTab}>
    {orgId !== 1 && <SetupWizard API={API} onDone={(et) => setEntityInfo(i => ({ ...i, individual: et === 'individual' }))} />}
    <ShellChrome
      mobileTop={
        <MobileTopBar
          title={activeTabObj ? sidebarLabel(activeTabObj) : ''}
          userName={userName}
          onOpenMore={() => setMoreOpen(true)}
          right={<>
            {learningButton}
            {role === 'broker' && <span className="text-[10px] bg-blue-800 text-blue-200 px-2 py-0.5 rounded-full">Брокер</span>}
            {role === 'accountant' && <span className="text-[10px] bg-emerald-800 text-emerald-100 px-2 py-0.5 rounded-full">Счетоводител</span>}
            {role !== 'accountant' && <NotificationBell API={API} basePath="/api/notifications" darkHeader onNavigate={notifyNavigate} />}
          </>}
        />
      }
      mobileNav={<>
        <MobileTabBar
          tabs={tabs}
          activeTab={validTab}
          onSelect={mobileSelect}
          onOpenMore={() => setMoreOpen(true)}
          moreOpen={moreOpen}
          labelFor={sidebarLabel}
          moreBadge={learningCount}
        />
        <MobileMoreSheet
          open={moreOpen}
          onClose={() => setMoreOpen(false)}
          tabs={tabs}
          activeTab={validTab}
          onSelect={mobileSelect}
          labelFor={sidebarLabel}
          userName={userName}
          orgLine={[orgId === 1 ? 'Sky Capital' : (brand?.name || null), PLAN_LABELS[orgPlan] || null].filter(Boolean).join(' · ')}
          uiMode={uiMode}
          onToggleUiMode={toggleUiMode}
          learningCount={learningCount}
          onOpenLearning={() => setShowLearning(true)}
          onLogout={handleLogout}
        />
      </>}
      sidebar={
        <Sidebar
          tabs={tabs}
          activeTab={validTab}
          onSelect={setActiveTab}
          labelFor={sidebarLabel}
          userName={userName}
          orgName={orgId === 1 ? 'Sky Capital' : (brand?.name || null)}
          planLabel={PLAN_LABELS[orgPlan] || null}
          onLogout={handleLogout}
          brandName={orgId !== 1 && brand?.name ? brand.name : 'Skyrent'}
        />
      }
      topbar={
        <div className="sky-topbar">
          <button
            onClick={toggleUiMode}
            title={uiMode === 'simple'
              ? 'Лесен изглед — само основните менюта. Натисни за всички.'
              : 'Разширен изглед — всички менюта. Натисни за опростен.'}
            className="text-xs px-2.5 py-1 rounded-full transition-colors whitespace-nowrap"
            style={{ border: '1px solid #DCD4C2', color: 'var(--muted)' }}
          >
            {uiMode === 'simple' ? 'Разширен изглед' : 'Лесен изглед'}
          </button>
          <ThemePicker />
          {role !== 'accountant' && <>
          <NotificationBell API={API} basePath="/api/notifications" onNavigate={notifyNavigate} />
          <button
            onClick={() => setShowLearning(true)}
            title="Учене от разговори (предложения от AI асистента)"
            className="relative px-2 py-1 rounded text-sm"
            style={{ color: 'var(--muted)' }}
          >
            🎓
            {learningCount > 0 && (
              <span className="absolute -top-1 -right-1 bg-red-500 text-white text-[10px] font-bold rounded-full min-w-[16px] h-[16px] px-1 flex items-center justify-center">
                {learningCount}
              </span>
            )}
          </button>
          </>}
          {role === 'broker' && <span className="text-xs bg-blue-800 text-blue-200 px-2 py-0.5 rounded-full">Брокер</span>}
          {role === 'accountant' && <span className="text-xs bg-emerald-800 text-emerald-100 px-2 py-0.5 rounded-full">Счетоводител</span>}
        </div>
      }
      header={
      <header className="shadow-lg" style={{ background: 'var(--shell-bg)' }}>
        <div className={`${SHELL_W} py-2 flex items-center gap-x-5 gap-y-2 flex-wrap`}>
          {/* Логото води към публичния сайт (/?site=1 работи и логнат) */}
          <a href="/?site=1" title="Към сайта" className="shrink-0" style={{ background: 'white', borderRadius: '7px', padding: '4px 10px', display: 'inline-flex', alignItems: 'center', textDecoration: 'none' }}>
            {/* org 1 (Sky Capital) → винаги PNG логото; чужди org-и → тяхно лого, иначе име */}
            {orgId !== 1 && brand?.logo ? (
              <img src={brand.logo} alt={brand.name} style={{ height: '42px', display: 'block' }} />
            ) : orgId !== 1 && brand?.name ? (
              <span style={{ fontWeight: 700, fontSize: '18px', color: '#0F1E18', padding: '8px 2px', display: 'block' }}>{brand.name}</span>
            ) : (
              <img src="/sky_capital_logo.png" alt="Sky Capital" style={{ height: '42px', display: 'block' }} />
            )}
          </a>
          <nav className="flex gap-1 flex-wrap items-center order-last basis-full">
            {tabs.map(tab => (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id)}
                style={validTab === tab.id
                  ? { background: 'var(--accent)', color: 'var(--accent-fg)' }
                  : { color: 'var(--shell-fg)' }}
                className={`shell-nav-btn px-3 py-1.5 rounded-md text-sm font-medium transition-colors ${
                  validTab === tab.id ? 'shadow font-semibold active' : ''
                }`}
              >
                {tab.id === 'invoices' && entityInfo.individual && !entityInfo.vat ? '📑 Доходи и данък' : tab.label}
              </button>
            ))}
          </nav>
          <div className="ml-auto flex items-center gap-3">
            <button
              onClick={toggleUiMode}
              title={uiMode === 'simple'
                ? 'Лесен изглед — само основните менюта. Натисни за всички.'
                : 'Разширен изглед — всички менюта. Натисни за опростен.'}
              className="text-xs px-2.5 py-1 rounded-full border border-white/20 text-slate-300 hover:text-white hover:bg-white/10 transition-colors whitespace-nowrap"
            >
              {uiMode === 'simple' ? '🔓 Разширен изглед' : '✨ Лесен изглед'}
            </button>
            <ThemePicker />
            {role !== 'accountant' && <>
            <NotificationBell
              API={API}
              basePath="/api/notifications"
              darkHeader
              onNavigate={notifyNavigate}
            />
            <button
              onClick={() => setShowLearning(true)}
              title="Учене от разговори (предложения от AI асистента)"
              className="relative text-slate-300 hover:text-white px-2 py-1 rounded hover:bg-white/10 transition-colors text-sm"
            >
              🎓
              {learningCount > 0 && (
                <span className="absolute -top-1 -right-1 bg-red-500 text-white text-[10px] font-bold rounded-full min-w-[16px] h-[16px] px-1 flex items-center justify-center">
                  {learningCount}
                </span>
              )}
            </button>
            </>}
            {userName && <span className="text-xs text-slate-400">{userName}</span>}
            {role === 'broker' && <span className="text-xs bg-blue-800 text-blue-200 px-2 py-0.5 rounded-full">Брокер</span>}
            {role === 'accountant' && <span className="text-xs bg-emerald-800 text-emerald-100 px-2 py-0.5 rounded-full">Счетоводител</span>}
            <button
              onClick={handleLogout}
              className="text-xs text-slate-400 hover:text-white px-2 py-1 rounded hover:bg-white/10 transition-colors"
            >
              Изход
            </button>
          </div>
        </div>
      </header>
      }
    >
      {showLearning && (
        <Suspense fallback={null}>
          <ChatLearning API={API} onClose={() => setShowLearning(false)} onChanged={refreshLearningCount} />
        </Suspense>
      )}

      <AnnouncementBar API={API} />

      <main className={`${SHELL_W} py-6`}>
        {role !== 'tenant' && role !== 'accountant' && <Onboarding API={API} tab={validTab} onNavigate={navigateTo} />}
        {role !== 'tenant' && entityInfo.individual && <TaxSeasonReminder onGoToTax={() => setActiveTab('invoices')} />}
        <ErrorBoundary resetKey={validTab}>
        <Suspense fallback={<TabFallback/>}>
          {validTab === 'dashboard' && <Dashboard API={API} onNavigate={navigateTo} />}
          {validTab === 'investor'  && <InvestorView API={API} />}
          {validTab === 'annual'    && <AnnualReport API={API} />}
          {validTab === 'accounting' && <Accounting API={API} onNavigate={navigateTo} />}
          {validTab === 'vat' && <Vat API={API} role={role} />}
          {validTab === 'market' && <MarketSignals API={API} />}
          {validTab === 'portfolio' && <Portfolio API={API} role={role} />}
          {validTab === 'deeds' && <Deeds API={API} />}
          {validTab === 'owners'    && <Owners API={API} />}
          {validTab === 'list'      && <List API={API} />}
          {validTab === 'tenants'   && <Tenants API={API} />}
          {validTab === 'invoices'  && <>
            {entityInfo.individual && <Chl50Report API={API} />}
            {(!entityInfo.individual || entityInfo.vat) && <Invoices API={API} role={role} />}
          </>}
          {validTab === 'contracts' && <Contracts API={API} role={role} />}
          {validTab === 'addons'    && <Addons API={API} />}
          {validTab === 'internet'  && <Internet API={API} />}
          {validTab === 'support'   && <Support API={API} />}
          {validTab === 'contacts'  && <Contacts API={API} />}
          {validTab === 'loans'     && <Loans API={API} />}
          {validTab === 'history'   && <History API={API} />}
          {validTab === 'expenses'  && <Expenses API={API} />}
          {validTab === 'import'    && <Import API={API} />}
          {validTab === 'smart'        && <Smart API={API} />}
          {validTab === 'access_chips' && <AccessChips API={API} />}
          {validTab === 'investments'  && <Investments API={API} />}
          {validTab === 'personal'     && <PersonalBudget />}
          {validTab === 'integrity'    && <Integrity API={API} />}
          {validTab === 'billing'      && <Billing API={API} />}
          {validTab === 'platform'     && <Platform API={API} />}
          {validTab === 'settings'     && <Settings API={API} />}
        </Suspense>
        </ErrorBoundary>
      </main>
    </ShellChrome>
    </ThemeProvider>
  )
}
