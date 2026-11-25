/** Electron can report an occluded workspace as hidden while the user works in another window. */
export function isBackgroundBrowserTab(): boolean {
  return document.hidden && !('desktopSettings' in window)
}
