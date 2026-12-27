import { useLayoutEffect, type RefObject } from 'react'

export function hostMenuButton(fromSidebar = false) {
  const shortcut = fromSidebar && document.querySelector<HTMLButtonElement>('[data-testid=computer-switch]')
  if (shortcut && shortcut.getBoundingClientRect().width > 0 && !shortcut.closest('[inert]')) return shortcut
  return document.querySelector<HTMLButtonElement>('[data-testid=host-menu]')
}

export function useHostPopoverPosition(ref: RefObject<HTMLElement | null>, enabled = true,
  triggerRef?: RefObject<HTMLButtonElement | null>, fromSidebar = false) {
  useLayoutEffect(() => {
    const panel = ref.current
    if (!enabled || !panel) return
    const viewport = window.visualViewport
    const gap = 8
    let anchor: HTMLButtonElement | null = null
    let rail: Element | null = null
    let controls: Element | null = null
    const observer = new ResizeObserver(position)
    const shell = document.querySelector('.shell')
    const anchorChanges = new MutationObserver(position)
    function position() {
      if (!panel) return
      const trigger = triggerRef ? triggerRef.current : hostMenuButton(fromSidebar)
      if (trigger !== anchor) {
        if (anchor) observer.unobserve(anchor)
        anchor = trigger
        if (anchor) observer.observe(anchor)
        if (rail) {
          observer.unobserve(rail)
          rail.removeEventListener('scroll', position)
        }
        rail = anchor?.closest('.desktop-rail') ?? null
        if (rail) observer.observe(rail)
        rail?.addEventListener('scroll', position, { passive: true })
        // An update or reconnect button can move the anchor without resizing it.
        if (controls) observer.unobserve(controls)
        controls = anchor?.closest('.rail-bottom') ?? null
        if (controls) observer.observe(controls)
      }
      const viewportLeft = viewport?.offsetLeft ?? 0
      const viewportTop = viewport?.offsetTop ?? 0
      const viewportWidth = viewport?.width ?? window.innerWidth
      const viewportHeight = viewport?.height ?? window.innerHeight
      const bounds = trigger?.getBoundingClientRect()
      // The toolbar search can replace the host button on a narrow screen.
      const target = bounds ?? (!triggerRef && window.matchMedia('(max-width: 719px)').matches
        ? document.querySelector('.topbar')?.getBoundingClientRect() : undefined)
      if (!trigger) anchorChanges.observe(document.body, { childList: true, subtree: true })
      else anchorChanges.disconnect()
      if (!target?.width || !target.height) {
        delete panel.dataset.positioned
        return
      }
      const railBounds = rail?.getBoundingClientRect()
      // The rail starts below the desktop window's draggable title bar.
      const top = Math.max(viewportTop, railBounds?.top ?? viewportTop) + gap
      const bottom = viewportTop + viewportHeight - gap
      const below = target.bottom + 6
      const edge = rail && bounds ? Math.min(bounds.bottom, bottom) : below
      // Scroll long content above the button. Only let the panel extend below
      // the button if less than a header and a row would fit there.
      const available = rail ? Math.min(bottom - top, Math.max(96, edge - top)) : bottom - below
      panel.style.maxWidth = Math.max(0, viewportWidth - gap * 2) + 'px'
      panel.style.maxHeight = Math.max(0, Math.min(480, available)) + 'px'
      if (rail) panel.style.setProperty('--rail-space-below', Math.max(0, bottom - edge) + 'px')
      const desiredLeft = railBounds ? railBounds.right + gap : (bounds ? bounds.left + bounds.width / 2 : viewportLeft + viewportWidth / 2) - panel.offsetWidth / 2
      panel.style.left = Math.max(viewportLeft + gap, Math.min(desiredLeft, viewportLeft + viewportWidth - panel.offsetWidth - gap)) + 'px'
      panel.style.top = edge + 'px'
      // Use the panel's current painted height, even in the frame where the
      // loading rows are replaced or a host's settings expand.
      panel.style.translate = rail ? `0 max(-100%, ${top - edge}px)` : 'none'
      panel.dataset.positioned = ''
    }
    position()
    observer.observe(panel)
    if (shell) observer.observe(shell)
    window.addEventListener('resize', position)
    window.addEventListener('pageshow', position)
    document.addEventListener('visibilitychange', position)
    viewport?.addEventListener('resize', position)
    viewport?.addEventListener('scroll', position)
    return () => {
      observer.disconnect()
      anchorChanges.disconnect()
      rail?.removeEventListener('scroll', position)
      window.removeEventListener('resize', position)
      window.removeEventListener('pageshow', position)
      document.removeEventListener('visibilitychange', position)
      viewport?.removeEventListener('resize', position)
      viewport?.removeEventListener('scroll', position)
    }
  }, [ref, enabled, triggerRef, fromSidebar])
}
