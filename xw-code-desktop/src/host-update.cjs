const crypto = require('node:crypto')
const fs = require('node:fs')

// Each desktop instance compares its own launched files with the prepared build.
// Re-copying an identical bundle must not ask the user to interrupt a session.
function trackHostFiles(files) {
  let lastStamp
  let digest
  function fingerprint() {
    const stamp = files.map(file => {
      const { ino, size, mtimeNs, ctimeNs } = fs.statSync(file, { bigint: true })
      return [ino, size, mtimeNs, ctimeNs].join('/')
    }).join('|')
    if (stamp !== lastStamp) {
      digest = files.map(file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')).join(':')
      lastStamp = stamp
    }
    return digest
  }
  try {
    const launched = fingerprint()
    return () => {
      try { return fingerprint() !== launched } catch { return false }
    }
  } catch { return () => false }
}

module.exports = { trackHostFiles }
