const fs = require('node:fs')
const path = require('node:path')

// The embedded Host derives its device profile from this absolute path. Reuse
// the previous installation in place so a rename preserves pairing and cookies.
function selectProfile(appData, productName, override) {
  if (override) return path.resolve(override)
  const current = path.join(appData, productName)
  const legacy = path.join(appData, 'DeepSeek Remote')
  // A reinstall can leave the settings in place without the runtime status
  // file. Keep the selected account even if an older branded folder exists.
  if (!fs.existsSync(legacy) ||
      ['desktop-status.json', 'resume.json', 'resume.backup.json', 'host-sharing.bin', 'host-sharing.bin.paused']
        .some(file => fs.existsSync(path.join(current, file))) ||
      (fs.existsSync(path.join(current, 'network.json')) && fs.existsSync(path.join(current, 'credentials.json')))) return current
  return legacy
}

function desktopInstance({ appData, localAppData, productName, override, preview }) {
  const dailyProfile = selectProfile(appData, productName)
  const previewProfile = path.join(localAppData || appData, productName, 'shared-preview')
  const profile = override ? path.resolve(override) : preview ? previewProfile : dailyProfile
  if (preview && !path.relative(profile, dailyProfile)) {
    throw new Error('预览实例需使用独立的配置目录，请检查 DSH_DESKTOP_USER_DATA。')
  }
  const kind = preview || !path.relative(profile, previewProfile) ? 'preview' : 'daily'
  return { profile, kind }
}

module.exports = { selectProfile, desktopInstance }
