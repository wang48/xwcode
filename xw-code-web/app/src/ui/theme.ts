import { useLayoutEffect, useState } from 'react'
import { iosBrowser, nativeMobileShell } from './pwa'
import { useMediaQuery } from './useMediaQuery'

export type Theme = 'light' | 'dark'
export type ThemePreference = Theme | 'system'

declare global {
  interface Window { xwNativeThemePreference?: ThemePreference }
}

export const themeLabels = { system: '跟随系统', light: '浅色', dark: '深色' } as const
// Electron pins nativeTheme to an explicit palette shared across server origins.
export const themeChoices: readonly ThemePreference[] = window.desktopAppearance
  ? ['light', 'dark'] : ['system', 'light', 'dark']
const STORAGE_KEY = 'dsh.theme'
const DARK_SCHEME = '(prefers-color-scheme: dark)'

function isPreference(value: unknown): value is ThemePreference {
  return themeChoices.some(choice => choice === value)
}

function savedPreference(): ThemePreference | undefined {
  try {
    const stored = localStorage.getItem(STORAGE_KEY)
    if (isPreference(stored)) return stored
  } catch { /* Storage can be unavailable in private browsing. */ }
}

export function readThemePreference(): ThemePreference {
  if (nativeMobileShell() && isPreference(window.xwNativeThemePreference)) return window.xwNativeThemePreference
  const requested = new URLSearchParams(location.search).get('theme')
  if (isPreference(requested)) return requested
  return window.desktopAppearance?.theme ?? savedPreference() ?? (window.desktopAppearance ? 'dark' : 'system')
}

export function resolveTheme(choice: ThemePreference, prefersDark: boolean): Theme {
  if (choice !== 'system') return choice
  return prefersDark ? 'dark' : 'light'
}

export function readInitialTheme(): Theme {
  return resolveTheme(readThemePreference(), window.matchMedia(DARK_SCHEME).matches)
}

export function applyTheme(theme: Theme, preference = readThemePreference()): void {
  const root = document.documentElement
  root.dataset.xwThemePreference = preference
  if (root.dataset.theme !== theme) {
    root.classList.add('theme-switching')
    root.dataset.theme = theme
    // Resolve the new palette with color transitions disabled, before painting.
    void root.offsetWidth
    root.classList.remove('theme-switching')
  }
  const iosStandalone = (navigator as Navigator & { standalone?: boolean }).standalone === true || (nativeMobileShell() && iosBrowser())
  root.toggleAttribute('data-ios-standalone', iosStandalone)
  const surface = iosStandalone ? '--workspace-canvas' : '--workspace-shell'
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', getComputedStyle(root).getPropertyValue(surface).trim())
}

export interface ThemeController {
  theme: Theme
  preference: ThemePreference
  setPreference: (choice: ThemePreference) => void
}

export function useTheme(): ThemeController {
  const [preference, setChoice] = useState(readThemePreference)
  const theme = resolveTheme(preference, useMediaQuery(DARK_SCHEME))

  useLayoutEffect(() => { applyTheme(theme, preference) }, [theme, preference])
  useLayoutEffect(() => {
    // Some WebViews deliver the app-wide choice after the page has mounted.
    function syncNativeChoice() {
      if (nativeMobileShell() && isPreference(window.xwNativeThemePreference)) setChoice(window.xwNativeThemePreference)
    }
    function syncStoredChoice() {
      // desktopAppearance is a launch snapshot. Never replay it after a user change.
      const choice = window.desktopAppearance ? savedPreference() : readThemePreference()
      if (choice) setChoice(choice)
    }
    function onStorage(event: StorageEvent) {
      if (event.storageArea === localStorage && (event.key === STORAGE_KEY || event.key === null)) syncStoredChoice()
    }
    function onPageShow(event: PageTransitionEvent) {
      if (event.persisted) syncStoredChoice()
    }
    window.addEventListener('storage', onStorage)
    window.addEventListener('pageshow', onPageShow)
    window.addEventListener('xw-native-preference', syncNativeChoice)
    syncNativeChoice()
    return () => {
      window.removeEventListener('storage', onStorage)
      window.removeEventListener('pageshow', onPageShow)
      window.removeEventListener('xw-native-preference', syncNativeChoice)
    }
  }, [])

  function setPreference(choice: ThemePreference) {
    setChoice(choice)
    try { localStorage.setItem(STORAGE_KEY, choice) } catch { /* still applies in this window */ }
    if (nativeMobileShell()) {
      window.xwNativeThemePreference = choice
      location.assign('xwcode://appearance?value=' + choice)
    }
  }

  return { theme, preference, setPreference }
}
