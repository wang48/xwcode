// Supplied by the desktop Web server on the initial HTML of a preview instance.
export const previewInstance = document.documentElement.dataset.xwInstance === 'preview'
export const instanceTitle = previewInstance ? 'XW Code · 预览' : 'XW Code'
