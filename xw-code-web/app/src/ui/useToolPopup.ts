import { useLayoutEffect, type RefObject } from 'react'

export function useToolPopup(open: boolean, setOpen: (value: boolean) => void, inRail: boolean,
  triggerRef: RefObject<HTMLButtonElement | null>, panelRef: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const trigger = triggerRef.current
    const panel = panelRef.current
    if (!open || !trigger || !panel) return
    const rail = inRail ? trigger.closest('.desktop-rail') : null
    const viewport = window.visualViewport
    function position() {
      if (!rail || !panel || !trigger) return
      const gap = 8
      const left = (viewport?.offsetLeft ?? 0) + gap
      const top = (viewport?.offsetTop ?? 0) + gap
      const height = (viewport?.height ?? innerHeight) - 2 * gap
      const right = left + (viewport?.width ?? innerWidth) - 2 * gap
      panel.style.maxHeight = Math.max(0, height) + 'px'
      panel.style.left = Math.max(left, Math.min(rail.getBoundingClientRect().right + gap, right - panel.offsetWidth)) + 'px'
      panel.style.top = Math.max(top, Math.min(trigger.getBoundingClientRect().top, top + height - panel.offsetHeight)) + 'px'
    }
    function outside(event: Event) {
      const target = event.target
      if (target instanceof Node && !trigger?.contains(target) && !panel?.contains(target)) setOpen(false)
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== 'Escape') return
      event.preventDefault()
      setOpen(false)
      trigger?.focus({preventScroll: true})
    }
    position()
    const observer = rail ? new ResizeObserver(position) : null
    observer?.observe(panel)
    observer?.observe(trigger)
    rail?.addEventListener('scroll', position)
    viewport?.addEventListener('resize', position)
    viewport?.addEventListener('scroll', position)
    window.addEventListener('resize', position)
    document.addEventListener('pointerdown', outside)
    document.addEventListener('focusin', outside)
    document.addEventListener('keydown', escape)
    const initialFocus = panel.querySelector<HTMLElement>('[role="menuitem"]:enabled') ?? panel
    initialFocus.focus({preventScroll: true})
    return () => {
      observer?.disconnect()
      rail?.removeEventListener('scroll', position)
      viewport?.removeEventListener('resize', position)
      viewport?.removeEventListener('scroll', position)
      window.removeEventListener('resize', position)
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('focusin', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [open, setOpen, inRail, triggerRef, panelRef])
}
