import { useCallback, useEffect, useRef } from 'react'

/**
 * Поведение на долен лист (bottom sheet) на телефон:
 *  - бутонът „Назад“ на Android / жестът назад затваря листа, вместо да
 *    напуска приложението (добавяме един запис в историята при отваряне);
 *  - Escape затваря;
 *  - страницата отдолу не скролва, докато листът е отворен.
 * Връща close() — ползвай я за всяко затваряне от бутон, за да махне и записа.
 */
export function useSheet(open, onClose) {
  const pushed = useRef(false)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  const close = useCallback(() => {
    if (pushed.current) {
      pushed.current = false
      try { window.history.back() } catch { /* */ }
    }
    onCloseRef.current()
  }, [])

  useEffect(() => {
    if (!open) return
    try { window.history.pushState({ skySheet: 1 }, ''); pushed.current = true } catch { pushed.current = false }
    const onPop = () => { pushed.current = false; onCloseRef.current() }
    const onKey = (e) => { if (e.key === 'Escape') close() }
    window.addEventListener('popstate', onPop)
    window.addEventListener('keydown', onKey)
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      window.removeEventListener('popstate', onPop)
      window.removeEventListener('keydown', onKey)
      document.body.style.overflow = prevOverflow
    }
  }, [open, close])

  return close
}
