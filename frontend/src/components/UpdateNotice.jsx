import React, { useEffect, useRef, useState } from 'react'

// Нова версия след деплой, без да затваряш приложението ръчно.
//
// Защо е нужно: инсталираното приложение (PWA) стои в паметта на телефона със
// стария JS. HTML-ът е network-first, но той се тегли само при ново отваряне —
// а „отварянето“ от началния екран обикновено само връща вече заредената страница.
//
// Как: при връщане на преден план (и на всеки 10 мин., докато е отворено) се
// тегли index.html без кеш и се сравнява името на главния бандъл
// (/assets/index-<hash>.js) с текущото.
//  - различно + приложението току-що се връща + никой не е писал последните 10 мин.
//    и няма отворен прозорец → презарежда тихо;
//  - иначе → лента „Има нова версия · Обнови“ (нищо написано не се губи).
// В режим за разработка (vite) няма /assets/ бандъл → не прави нищо.

const CHECK_EVERY = 10 * 60 * 1000
const MIN_GAP = 60 * 1000
const TYPED_RECENTLY = 10 * 60 * 1000
const RELOADED_KEY = 'skyrent_update_reloaded_for'

const BUNDLE_RE = /\/assets\/index-[\w-]+\.js/

function currentBundle() {
  const s = document.querySelector('script[type="module"][src*="/assets/"]')
  const m = s && (s.getAttribute('src') || '').match(BUNDLE_RE)
  return m ? m[0] : null
}

async function latestBundle() {
  // уникален адрес + no-store: минава покрай HTTP кеша, Cloudflare и SW (виж public/sw.js)
  const r = await fetch(`/index.html?__v=${Date.now()}`, { cache: 'no-store', credentials: 'same-origin' })
  if (!r.ok) return null
  const m = (await r.text()).match(BUNDLE_RE)
  return m ? m[0] : null
}

export default function UpdateNotice() {
  const [ready, setReady] = useState(false)
  const lastInput = useRef(0)
  const lastCheck = useRef(0)
  const wasHidden = useRef(false)

  useEffect(() => {
    const mine = currentBundle()
    if (!mine) return undefined

    const onInput = () => { lastInput.current = Date.now() }
    const busy = () =>
      Date.now() - lastInput.current < TYPED_RECENTLY ||
      !!document.querySelector('[role="dialog"], .fixed.inset-0')

    const check = async (resumed) => {
      if (Date.now() - lastCheck.current < MIN_GAP) return
      lastCheck.current = Date.now()
      let latest = null
      try { latest = await latestBundle() } catch { return }
      if (!latest || latest === mine) return
      let already = null
      try { already = sessionStorage.getItem(RELOADED_KEY) } catch {}
      // Веднъж вече презаредено за същата версия и пак е старата → без цикъл, само лентата
      if (resumed && !busy() && already !== latest) {
        try { sessionStorage.setItem(RELOADED_KEY, latest) } catch {}
        window.location.reload()
        return
      }
      setReady(true)
    }

    const onVis = () => {
      if (document.visibilityState === 'hidden') { wasHidden.current = true; return }
      const resumed = wasHidden.current
      wasHidden.current = false
      check(resumed)
    }

    document.addEventListener('input', onInput, true)
    document.addEventListener('visibilitychange', onVis)
    const t = setInterval(() => { if (document.visibilityState === 'visible') check(false) }, CHECK_EVERY)
    return () => {
      document.removeEventListener('input', onInput, true)
      document.removeEventListener('visibilitychange', onVis)
      clearInterval(t)
    }
  }, [])

  if (!ready) return null
  return (
    <div className="sky-update" role="status">
      <span>Има нова версия на Skyrent</span>
      <button type="button" onClick={() => window.location.reload()}>Обнови</button>
      <button type="button" className="sky-update-x" aria-label="По-късно" onClick={() => setReady(false)}>×</button>
    </div>
  )
}
