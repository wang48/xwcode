import { useEffect } from 'react'

/** Share the keyboard-visible viewport with the shell and dialogs mounted outside it. */
export function useMobileViewport() {
  useEffect(() => {
    const viewport = window.visualViewport
    if (!viewport || navigator.maxTouchPoints === 0) return
    const root = document.documentElement
    const style = root.style
    let restingWidth = innerWidth
    let restingHeight = innerHeight
    let frame = 0
    let settleTimer = 0
    let shellCorrection = 0
    let triedRootReset = false
    const editing = (el: EventTarget | null) => el instanceof HTMLElement &&
      (el.isContentEditable || el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement &&
        ['text', 'email', 'search', 'tel', 'url', 'number', 'password'].includes(el.type))
    function clear() {
      root.removeAttribute('data-keyboard-open')
      root.removeAttribute('data-composer-keyboard')
      style.removeProperty('--mobile-viewport-height')
      style.removeProperty('--mobile-viewport-top')
      style.removeProperty('--mobile-viewport-bottom')
      style.removeProperty('--pwa-keyboard-pan')
      shellCorrection = 0
      triedRootReset = false
    }
    const sync = () => {
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        const field = document.activeElement
        const focused = editing(field)
        if (innerWidth !== restingWidth || (!focused && viewport.scale === 1)) {
          restingWidth = innerWidth
          restingHeight = innerHeight
        }
        // Home Screen WebKit can shrink BOTH viewports. The current layout
        // height alone loses the keyboard signal (and restores home-bar padding).
        const standalone = root.hasAttribute('data-ios-standalone')
        const fullHeight = standalone ? Math.max(restingHeight, innerHeight) : innerHeight
        const height = Math.min(viewport.height, innerHeight)
        // In portrait the keyboard can briefly report only enough space for the
        // status bar and header. Applying that frame clips even the focused row.
        if (standalone && focused && viewport.scale === 1) {
          let minimumHeight = 96
          const dock = field?.closest('.composer-dock')
          if (restingHeight > restingWidth && dock && field) {
            const header = document.querySelector<HTMLElement>('.topbar-wrap')
            const edge = document.querySelector<HTMLElement>('.pwa-status-edge')
            const controls = dock.querySelector<HTMLElement>('.composer-bar')
            const lineHeight = parseFloat(getComputedStyle(field).lineHeight) || field.clientHeight
            minimumHeight = Math.max(minimumHeight, (header?.offsetHeight ?? 0) + (edge?.offsetHeight ?? 0)
              + (controls?.offsetHeight ?? 0) + lineHeight)
          }
          if (!Number.isFinite(height) || height < minimumHeight) return
        }
        // Ignore small changes from browser controls or an external keyboard.
        const keyboardOpen = focused && viewport.scale === 1 && fullHeight - height >= 100
        // After IME dismissal WebKit can retain a stale height until the next gesture.
        if (!Number.isFinite(height) || height <= 0 || viewport.scale === 1 &&
            (!focused || (!keyboardOpen && height >= innerHeight - 1))) {
          clear()
          return
        }
        root.toggleAttribute('data-keyboard-open', keyboardOpen)
        // Apply the compact layout on the same frame as the viewport. A :focus
        // selector would move the send button between touch-down and click.
        root.toggleAttribute('data-composer-keyboard', keyboardOpen && field?.id === 'composer-input')
        // Fixed UI uses layout-viewport coordinates. WebKit can still report
        // offsets from before the caret pan after its layout has already shrunk.
        const availableOffset = innerHeight - height
        let offset = viewport.offsetTop
        if (standalone && focused && viewport.scale === 1) {
          // The same pan has two readings. During an IME transition just one
          // can remain large enough to push the entire shell below the screen.
          offset = Math.min(offset, viewport.pageTop - window.scrollY)
        }
        const top = Number.isFinite(offset) ? Math.min(availableOffset, Math.max(0, offset)) : 0
        style.setProperty('--mobile-viewport-height', height + 'px')
        style.setProperty('--mobile-viewport-top', top + 'px')
        style.setProperty('--mobile-viewport-bottom', (availableOffset - top) + 'px')

        // WKWebView can pan a fixed root with the document even when the layout
        // viewport only partially shrinks. A modal dialog has its own positioning.
        const shell = standalone && keyboardOpen && !field?.closest('dialog')
          ? field?.closest<HTMLElement>('.shell, .mobile-connect') : null
        let correction = 0
        if (shell && (window.scrollY > 0 || shellCorrection > 0)) {
          const missing = () => top + shellCorrection - shell.getBoundingClientRect().top
          if (!triedRootReset && window.scrollY > 0 && missing() > 1) {
            triedRootReset = true
            window.scrollTo({ top: 0, behavior: 'instant' })
            sync()
          }
          // If WebKit keeps the native pan, compensate only the displacement
          // we measured. A normally anchored fixed shell needs no correction.
          const pan = Math.max(0, window.scrollY, -document.body.getBoundingClientRect().top)
          correction = Math.min(pan, Math.max(0, missing()))
        }
        if (!shell) triedRootReset = false
        if (correction !== shellCorrection) {
          shellCorrection = correction
          if (correction) style.setProperty('--pwa-keyboard-pan', correction + 'px')
          else style.removeProperty('--pwa-keyboard-pan')
        }
      })
    }
    const restore = () => {
      sync()
      if (!editing(document.activeElement) && viewport.scale === 1 && window.scrollY !== 0) window.scrollTo(0, 0)
    }
    const startEditing = (event: FocusEvent) => {
      if (!editing(event.target)) return
      // A second tap can arrive after the keyboard retracts but before the
      // resize frame records the restored layout. Capture it while it is visible.
      if (viewport.scale === 1 && root.hasAttribute('data-ios-standalone')) {
        restingHeight = innerWidth === restingWidth ? Math.max(restingHeight, innerHeight) : innerHeight
        restingWidth = innerWidth
      }
      sync()
      // WebKit can publish its final keyboard geometry after the resize event.
      clearTimeout(settleTimer)
      settleTimer = window.setTimeout(sync, 400)
    }
    const endEditing = (event: FocusEvent) => {
      if (!editing(event.target)) return
      restore()
      clearTimeout(settleTimer)
      settleTimer = window.setTimeout(restore, 400)
    }
    sync()
    viewport.addEventListener('resize', sync)
    viewport.addEventListener('scroll', sync)
    window.addEventListener('pageshow', sync)
    window.addEventListener('resize', sync)
    window.addEventListener('scroll', sync)
    document.addEventListener('focusin', startEditing)
    document.addEventListener('focusout', endEditing)
    return () => {
      cancelAnimationFrame(frame)
      clearTimeout(settleTimer)
      viewport.removeEventListener('resize', sync)
      viewport.removeEventListener('scroll', sync)
      window.removeEventListener('pageshow', sync)
      window.removeEventListener('resize', sync)
      window.removeEventListener('scroll', sync)
      document.removeEventListener('focusin', startEditing)
      document.removeEventListener('focusout', endEditing)
      clear()
    }
  }, [])
}
