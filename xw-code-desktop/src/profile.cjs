const fs = require('node:fs')
const path = require('node:path')

// The embedded Host derives its device profile from this absolute path. Reuse
// the previous installation in place so a rename preserves pairing and cookies.
function selectProfile(appData, productName, override) {
  if (override) return path.resolve(override)
  const current = path.join(appData, productName)
  const legacy = path.join(appData, 'DeepSeek Remote')
  if (fs.existsSync(path.join(current, 'desktop-status.json')) || !fs.existsSync(legacy)) return current
  return legacy
}

module.exports = { selectProfile }
