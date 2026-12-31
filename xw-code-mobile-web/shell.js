// Loaded by both native wrappers after navigation to the configured server.
(() => {
  const root = document.documentElement
  if (!root || document.getElementById('xw-native-compat')) return
  const style = document.createElement('style')
  style.id = 'xw-native-compat'
  style.textContent = '.pwa-install-notice,.pwa-install-action,[data-testid="pwa-settings"]{display:none!important}'
  document.head.append(style)

  function sendEscape(target) {
    const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    target.dispatchEvent(event)
    return event.defaultPrevented
  }

  // Native callers evaluate this synchronously in the main frame. A missing
  // draft report (older server) is never permission to discard the page.
  window.xwNativeNavigation = back => {
    if (back) {
      const dialogs = document.querySelectorAll('dialog[open]')
      const dialog = document.activeElement?.closest('dialog[open]') || dialogs[dialogs.length - 1]
      if (dialog) {
        // Escape belongs to the expanded input before the surrounding login sheet.
        const field = dialog.querySelector('.login-suggestion-field input[aria-expanded="true"]')
        if (field && sendEscape(field)) return 'handled'
        // Closing this editor discards its draft. Leave that to its own buttons.
        if (dialog.matches('.codex-queue-editor') && window.xwNativePendingDrafts !== false) return 'handled'
        if (dialog.requestClose) dialog.requestClose()
        else if (dialog.dispatchEvent(new Event('cancel', { cancelable: true }))) dialog.close()
        return 'handled'
      }
      // Native Back is evaluated by the wrapper, so the browser never gets
      // the opportunity to light-dismiss HTML popovers (e.g. session details).
      // Older WebViews lack both hidePopover and the :popover-open selector.
      const popovers = [...document.querySelectorAll('[popover]')].filter(element =>
        typeof element.hidePopover === 'function' && element.matches(':popover-open'))
      if (popovers.length) {
        popovers[popovers.length - 1].hidePopover()
        return 'handled'
      }
      const popup = document.querySelector('[role="menu"], .host-picker-dropdown, .stats-detail-close, .rail-menu-panel[role="dialog"]')
      if (popup) {
        sendEscape(popup)
        return 'handled'
      }
      const button = document.querySelector('.drawer-open .scrim')
        || document.querySelector('.mobile-session-search [aria-label="关闭搜索"], [data-testid="back-button"]')
      if (button) { button.click(); return 'handled' }
    }
    return window.xwNativePendingDrafts === false ? 'clean' : 'confirm'
  }

  const appearance = matchMedia('(prefers-color-scheme: dark)')
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  const modern = () => root.hasAttribute('data-xw-theme-preference')
  let memoryChoice
  function legacyChoice() {
    if (['system', 'light', 'dark'].includes(window.xwNativeThemePreference)) return window.xwNativeThemePreference
    let choice = memoryChoice
    try { choice = localStorage.getItem('dsh.theme') || choice } catch {}
    if (['system', 'light', 'dark'].includes(choice)) return choice
    const requested = new URLSearchParams(location.search).get('theme')
    return ['light', 'dark'].includes(requested) ? requested : 'system'
  }
  function sync() {
    if (!modern()) {
      const choice = legacyChoice()
      const theme = choice !== 'system' ? choice : (window.xwNativeSystemDark ?? appearance.matches) ? 'dark' : 'light'
      if (root.dataset.theme !== theme) root.dataset.theme = theme
      if (ios && !root.hasAttribute('data-ios-standalone')) root.setAttribute('data-ios-standalone', '')
    }
    const light = root.dataset.theme === 'light'
    const color = getComputedStyle(root).getPropertyValue(ios ? '--workspace-canvas' : '--workspace-shell').trim()
      || (light ? (ios ? '#ffffff' : '#f5f5f4') : (ios ? '#181818' : '#1b1c1d'))
    const meta = document.querySelector('meta[name="theme-color"]')
    if (!modern() && meta && meta.content !== color) meta.content = color
  }
  new MutationObserver(sync).observe(root, {
    attributes: true, attributeFilter: ['data-theme', 'data-xw-theme-preference', 'data-ios-standalone'],
  })
  appearance.addListener(sync)
  window.addEventListener('xw-native-preference', sync)
  sync()

  function chooseTheme() {
    const dialog = document.createElement('dialog')
    dialog.className = 'about-dialog'
    dialog.setAttribute('aria-label', '外观')
    dialog.innerHTML = '<article><header><h2>外观</h2><button type="button" class="link-btn">关闭</button></header></article>'
    const article = dialog.firstElementChild
    article.querySelector('button').onclick = () => dialog.close()
    const labels = { system: '跟随系统', light: '浅色', dark: '深色' }
    for (const [value, label] of Object.entries(labels)) {
      const item = document.createElement('button')
      item.type = 'button'
      item.className = 'menu-item'
      const active = legacyChoice() === value
      item.setAttribute('aria-pressed', String(active))
      item.textContent = label + (active ? ' ✓' : '')
      item.onclick = () => {
        memoryChoice = value
        window.xwNativeThemePreference = value
        try { localStorage.setItem('dsh.theme', value) } catch {}
        sync()
        dialog.close()
        location.href = 'xwcode://appearance?value=' + value
      }
      article.append(item)
    }
    dialog.onclose = () => dialog.remove()
    dialog.onclick = event => { if (event.target === dialog) dialog.close() }
    document.body.append(dialog)
    dialog.showModal()
  }

  // Older clients otherwise open the browser-only server manager or navigate
  // to another origin inside the existing server's WebView.
  document.addEventListener('click', event => {
    if (modern()) return
    const button = event.target.closest?.('button')
    if (!button) return
    const label = button.getAttribute('aria-label') || button.textContent.trim()
    if (button.matches('[data-testid="theme-toggle"]') || /^切换到[浅深]色主题$/.test(label)) {
      event.preventDefault()
      event.stopImmediatePropagation()
      chooseTheme()
    } else if (button.closest('.endpoint-picker') && ['切换服务器', '管理服务器'].includes(label)) {
      event.preventDefault()
      event.stopImmediatePropagation()
      location.href = 'xwcode://servers'
    }
  }, true)
  document.addEventListener('submit', event => {
    if (modern()) return
    const field = event.target.querySelector('#login-server')
    if (!field) return
    let address
    try { address = new URL(field.value) } catch { return }
    if (!['http:', 'https:'].includes(address.protocol) || address.username || address.password
      || address.origin === location.origin) return
    event.preventDefault()
    event.stopImmediatePropagation()
    location.href = 'xwcode://servers?address=' + encodeURIComponent(address.origin)
  }, true)
})()
