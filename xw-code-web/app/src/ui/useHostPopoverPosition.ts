import { useLayoutEffect, type RefObject } from 'react'

export const hostMenuButton = () => document.querySelector<HTMLButtonElement>('[data-testid=host-menu]')

export function useHostPopoverPosition(ref: RefObject<HTMLElement | null>, enabled = true) {
  useLayoutEffect(() => {
    const panel = ref.current
    if (!enabled || !panel) return
    const viewport = window.visualViewport
    const gap = 8
    let anchor: HTMLButtonElement | null = null
    let rail: Element | null = null
    const observer = new ResizeObserver(position)
    const shell = document.querySelector('.shell')
    const anchorChanges = new MutationObserver(position)
    function position() {
      if (!panel) return
      const trigger = hostMenuButton()
      if (trigger !== anchor) {
        if (anchor) observer.unobserve(anchor)
        anchor = trigger
        if (anchor) observer.observe(anchor)
        rail?.removeEventListener('scroll', position)
        rail = anchor?.closest('.desktop-rail') ?? null
        rail?.addEventListener('scroll', position, { passive: true })
      }
      const viewportLeft = viewport?.offsetLeft ?? 0
      const viewportTop = viewport?.offsetTop ?? 0
      const viewportWidth = viewport?.width ?? window.innerWidth
      const viewportHeight = viewport?.height ?? window.innerHeight
      const bounds = trigger?.getBoundingClientRect()
      // The toolbar search can replace the host button on a narrow screen.
      const target = bounds ?? (window.matchMedia('(max-width: 719px)').matches
        ? document.querySelector('.topbar')?.getBoundingClientRect() : undefined)
      if (!trigger) anchorChanges.observe(document.body, { childList: true, subtree: true })
      else anchorChanges.disconnect()
      if (!target?.width || !target.height) {
        delete panel.dataset.positioned
        return
      }
      const railBounds = rail?.getBoundingClientRect()
      const below = target.bottom + 6
      panel.style.maxWidth = Math.max(0, viewportWidth - gap * 2) + 'px'
      panel.style.maxHeight = Math.max(0, Math.min(480, rail ? viewportHeight - gap * 2 : viewportTop + viewportHeight - below - gap)) + 'px'
      const desiredLeft = railBounds ? railBounds.right + gap : (bounds ? bounds.left + bounds.width / 2 : viewportLeft + viewportWidth / 2) - panel.offsetWidth / 2
      panel.style.left = Math.max(viewportLeft + gap, Math.min(desiredLeft, viewportLeft + viewportWidth - panel.offsetWidth - gap)) + 'px'
      const edge = rail && bounds ? Math.min(bounds.bottom, viewportTop + viewportHeight - gap) : below
      panel.style.top = edge + 'px'
      // Use the panel's current painted height, even in the frame where the
      // loading rows are replaced or a host's settings expand.
      panel.style.translate = rail ? `0 max(-100%, ${viewportTop + gap - edge}px)` : 'none'
      panel.dataset.positioned = ''
    }
    position()
    observer.observe(panel)
    if (shell) observer.observe(shell)
    window.addEventListener('resize', position)
    viewport?.addEventListener('resize', position)
    viewport?.addEventListener('scroll', position)
    return () => {
      observer.disconnect()
      anchorChanges.disconnect()
      rail?.removeEventListener('scroll', position)
      window.removeEventListener('resize', position)
      viewport?.removeEventListener('resize', position)
      viewport?.removeEventListener('scroll', position)
    }
  }, [ref, enabled])
}
