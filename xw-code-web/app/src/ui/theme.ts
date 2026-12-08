import { useCallback, useLayoutEffect, useState } from 'react'

export type Theme = 'light' | 'dark'

const STORAGE_KEY = 'dsh.theme'

function isTheme(value: unknown): value is Theme {
  return value === 'light' || value === 'dark'
}

function storedTheme(): Theme | undefined {
  try {
    const value = localStorage.getItem(STORAGE_KEY)
    return isTheme(value) ? value : undefined
  } catch {
    return undefined
  }
}

export function readInitialTheme(): Theme {
  const initial = document.documentElement.dataset.theme
  if (isTheme(initial)) return initial
  // Fallback for hosts that block the small pre-paint script in index.html.
  const requested = new URLSearchParams(location.search).get('theme')
  if (isTheme(requested)) return requested
  return window.desktopAppearance?.theme ?? storedTheme() ?? 'dark'
}

export function applyTheme(theme: Theme): void {
  const root = document.documentElement
  if (root.dataset.theme !== theme) {
    root.classList.add('theme-switching')
    root.dataset.theme = theme
    // Resolve the new palette with color transitions disabled, before painting.
    void root.offsetWidth
    root.classList.remove('theme-switching')
  }
  const iosStandalone = (navigator as Navigator & { standalone?: boolean }).standalone === true
  root.toggleAttribute('data-ios-standalone', iosStandalone)
  const surface = iosStandalone ? '--workspace-canvas' : '--workspace-shell'
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', getComputedStyle(root).getPropertyValue(surface).trim())
}

export interface ThemeController {
  theme: Theme
  toggleTheme: () => void
}

export function useTheme(): ThemeController {
  const [theme, setTheme] = useState(readInitialTheme)

  useLayoutEffect(() => {
    function syncStoredTheme() {
      const choice = storedTheme()
      if (!choice) return
      applyTheme(choice)
      setTheme(choice)
    }
    function onStorage(event: StorageEvent) {
      if (event.storageArea === localStorage && (event.key === STORAGE_KEY || event.key === null)) syncStoredTheme()
    }
    function onPageShow(event: PageTransitionEvent) {
      if (event.persisted) syncStoredTheme()
    }
    window.addEventListener('storage', onStorage)
    window.addEventListener('pageshow', onPageShow)
    return () => {
      window.removeEventListener('storage', onStorage)
      window.removeEventListener('pageshow', onPageShow)
    }
  }, [])

  const toggleTheme = useCallback(() => {
    const next = readInitialTheme() === 'dark' ? 'light' : 'dark'
    applyTheme(next)
    setTheme(next)
    try { localStorage.setItem(STORAGE_KEY, next) } catch { /* still applies in this window */ }
  }, [])

  return { theme, toggleTheme }
}
