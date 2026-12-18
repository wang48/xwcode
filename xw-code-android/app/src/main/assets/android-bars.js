;(() => {
  if (window.xwBarsObserver) return
  const root = document.documentElement
  const meta = document.querySelector('meta[name="theme-color"]')
  const systemDark = matchMedia('(prefers-color-scheme: dark)')
  function sync() {
    // Some WebViews cache the Activity's initial light/dark theme. Keep both
    // the local picker and the remote page in sync without changing the choice.
    const night = window.xwNativeSystemDark ?? systemDark.matches
    if (root.dataset.xwThemePreference === 'system' && root.dataset.theme !== (night ? 'dark' : 'light')) {
      root.dataset.theme = night ? 'dark' : 'light'
      if (meta) meta.content = getComputedStyle(root).getPropertyValue('--workspace-shell').trim()
    }
    const dark = root.dataset.theme ? root.dataset.theme === 'dark' : night
    XWSystemBars.color(meta?.content || (dark ? '#1b1c1d' : '#f5f5f4'))
  }
  const observer = new MutationObserver(sync)
  if (meta) observer.observe(meta, { attributes: true, attributeFilter: ['content'] })
  observer.observe(root, { attributes: true, attributeFilter: ['data-theme', 'data-xw-theme-preference'] })
  window.xwBarsObserver = observer
  window.addEventListener('xw-native-preference', sync)
  systemDark.addListener(sync)
  sync()
})()
