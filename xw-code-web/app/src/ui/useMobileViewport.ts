import { useEffect } from 'react'

/** Share the keyboard-visible viewport with the shell and dialogs mounted outside it. */
export function useMobileViewport() {
  useEffect(() => {
    const viewport = window.visualViewport
    if (!viewport || navigator.maxTouchPoints === 0) return
    const style = document.documentElement.style
    let frame = 0
    let restoreTimer = 0
    const editing = (el: EventTarget | null) => el instanceof HTMLElement &&
      (el.isContentEditable || el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement &&
        ['text', 'email', 'search', 'tel', 'url', 'number', 'password'].includes(el.type))
    function clear() {
      style.removeProperty('--mobile-viewport-height')
      style.removeProperty('--mobile-viewport-top')
      style.removeProperty('--mobile-viewport-bottom')
    }
    const sync = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        // After IME dismissal WebKit can retain a stale height until the next gesture.
        if (viewport.height <= 0 || viewport.scale === 1 &&
            (!editing(document.activeElement) || viewport.height >= innerHeight - 1)) {
          clear()
          return
        }
        style.setProperty('--mobile-viewport-height', viewport.height + 'px')
        style.setProperty('--mobile-viewport-top', viewport.offsetTop + 'px')
        style.setProperty('--mobile-viewport-bottom', Math.max(0, innerHeight - viewport.height - viewport.offsetTop) + 'px')
      })
    }
    const restore = () => {
      sync()
      if (!editing(document.activeElement) && viewport.scale === 1 && window.scrollY !== 0) window.scrollTo(0, 0)
    }
    const endEditing = (event: FocusEvent) => {
      if (!editing(event.target)) return
      restore()
      clearTimeout(restoreTimer)
      restoreTimer = window.setTimeout(restore, 400)
    }
    sync()
    viewport.addEventListener('resize', sync)
    viewport.addEventListener('scroll', sync)
    window.addEventListener('pageshow', sync)
    window.addEventListener('resize', sync)
    document.addEventListener('focusin', sync)
    document.addEventListener('focusout', endEditing)
    return () => {
      cancelAnimationFrame(frame)
      clearTimeout(restoreTimer)
      viewport.removeEventListener('resize', sync)
      viewport.removeEventListener('scroll', sync)
      window.removeEventListener('pageshow', sync)
      window.removeEventListener('resize', sync)
      document.removeEventListener('focusin', sync)
      document.removeEventListener('focusout', endEditing)
      clear()
    }
  }, [])
}
