;(() => {
  if (window.xwBarsObserver) return
  const root = document.documentElement
  const meta = document.querySelector('meta[name="theme-color"]')
  const systemDark = matchMedia('(prefers-color-scheme: dark)')
  function sync() {
    const dark = root.dataset.theme ? root.dataset.theme === 'dark' : systemDark.matches
    XWSystemBars.color(meta?.content || (dark ? '#1b1c1d' : '#f5f5f4'))
  }
  const observer = new MutationObserver(sync)
  if (meta) observer.observe(meta, { attributes: true, attributeFilter: ['content'] })
  observer.observe(root, { attributes: true, attributeFilter: ['data-theme'] })
  window.xwBarsObserver = observer
  systemDark.addListener(sync)
  sync()
})()
