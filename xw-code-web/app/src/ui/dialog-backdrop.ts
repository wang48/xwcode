import type { MouseEvent } from 'react'

/** Backdrop clicks target the dialog itself, as do taps on its internal padding. */
export function isDialogBackdrop(event: MouseEvent<HTMLElement>): boolean {
  if (event.target !== event.currentTarget) return false
  const bounds = event.currentTarget.getBoundingClientRect()
  return event.clientX < bounds.left || event.clientX > bounds.right ||
    event.clientY < bounds.top || event.clientY > bounds.bottom
}
