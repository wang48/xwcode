  const settingsView = window.desktopSettingsView
  const root = document.documentElement
  let theme = settingsView?.theme
  if (theme !== 'dark' && theme !== 'light') {
    try { theme = localStorage.getItem('dsh.theme') } catch {}
  }
  root.dataset.theme = theme === 'light' ? 'light' : 'dark'
  root.toggleAttribute('data-embedded', settingsView?.embedded === true)
  settingsView?.alignSidebar?.()
  const initialSection = settingsView?.currentSection()
  const pendingSection = !initialSection && settingsView?.readSection?.().catch(() => null)
