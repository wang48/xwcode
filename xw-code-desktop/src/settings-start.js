if (initialSection) selectPage(initialSection)
if (pendingSection) pendingSection.then(section => {
  if (!pageSelected && section) selectPage(section)
})
document.addEventListener('keydown', event => {
  if (event.isComposing || event.keyCode === 229 || event.defaultPrevented) return
  // Holding Escape must not dismiss the parent page after going back.
  if (event.key === 'Escape' && event.repeat) {
    event.preventDefault()
    return
  }
  if (document.querySelector('dialog[open], :popover-open')) return
  if (!root.hasAttribute('data-computer-flow') && (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'f') {
    event.preventDefault()
    searchField.focus()
    searchField.select()
    return
  }
  if (event.key !== 'Escape') return
  if (searchField.value && document.activeElement.closest('.settings-sidebar')) {
    event.preventDefault()
    searchField.value = ''
    filterCategories()
    searchField.focus()
    return
  }
  const cancelEdit = document.activeElement.closest('.editor-actions')?.querySelector('#cancel-account, #cancel-password')
  if (cancelEdit) {
    event.preventDefault()
    cancelEdit.click()
    return
  }
  if (currentSection === 'setup' || currentSection === 'join') {
    event.preventDefault()
    el(currentSection + '-back').click()
  } else if (!hostsPanel.hidden && hostDetailsRoute) {
    event.preventDefault()
    navigatePage('hosts')
  } else if (!backButton.hidden) {
    event.preventDefault()
    backButton.click()
  } else if (settingsView?.embedded) void run(bridge.returnHome)
})
poll()
setInterval(poll, 5000)
