import { useCallback, useRef } from 'react'

/**
 * Auto-hide chrome (topbar / options) while the user scrolls a conversation
 * down; reveal it again when scrolling up or returning to the top.
 *
 * Thresholds + a 120ms toggle lock keep the state stable during streaming
 * reflows and momentum scrolling (no per-frame setState).
 */
export function useChromeAutoHide(onChange: (hidden: boolean) => void): {
  handleChromeScroll: (element: HTMLElement, userScroll?: boolean) => void
  resetChrome: () => void
} {
  const lastTopRef = useRef(0)
  const lastToggleRef = useRef(0)
  const hiddenRef = useRef(false)
  // Hiding the chrome grows the scroll viewport, which can clamp scrollTop and
  // emit a small negative delta — do not treat that as an intentional scroll up.
  const suppressShowUntilRef = useRef(0)

  const resetChrome = useCallback(() => {
    lastTopRef.current = 0
    lastToggleRef.current = 0
    if (hiddenRef.current) {
      hiddenRef.current = false
      onChange(false)
    }
  }, [onChange])

  const handleChromeScroll = useCallback(
    (element: HTMLElement, userScroll = true) => {
      const top = element.scrollTop
      const delta = top - lastTopRef.current
      lastTopRef.current = top
      if (!userScroll) return

      if (top <= 24) {
        if (hiddenRef.current) {
          hiddenRef.current = false
          onChange(false)
        }
        return
      }

      if (Math.abs(delta) < 8) return
      const now = Date.now()
      if (now - lastToggleRef.current < 120) return

      if (delta > 8 && !hiddenRef.current) {
        hiddenRef.current = true
        lastToggleRef.current = now
        suppressShowUntilRef.current = now + 500
        onChange(true)
      } else if (delta < -8 && hiddenRef.current) {
        if (now < suppressShowUntilRef.current) return
        hiddenRef.current = false
        lastToggleRef.current = now
        onChange(false)
      }
    },
    [onChange],
  )

  return { handleChromeScroll, resetChrome }
}
