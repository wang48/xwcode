// Read-only preflight. The GitHub workflow owns publication and signing checks.
const fs = require('node:fs')
const path = require('node:path')

function releasePlan(root, request) {
  const read = file => fs.readFileSync(path.join(root, file), 'utf8')
  const desktop = JSON.parse(read('xw-code-desktop/package.json'))
  const { version } = desktop
  const match = typeof version === 'string' && /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(-rc\.[1-9]\d*)?$/.exec(version)
  if (!match) throw new Error('Expected X.Y.Z or X.Y.Z-rc.N')
  const tag = 'v' + version
  const rc = Boolean(match[1])
  if (request) {
    const { publishRc, stableTag } = request
    if (rc ? publishRc !== 'true' || stableTag : publishRc !== 'false' || stableTag !== tag) {
      throw new Error('Release channel or typed tag does not match ' + tag)
    }
  }
  for (const dir of ['xw-code-desktop', 'xw-code-web/app', 'xw-code-host']) {
    const pkg = JSON.parse(read(dir + '/package.json'))
    const lock = JSON.parse(read(dir + '/package-lock.json'))
    if ([pkg.version, lock.version, lock.packages?.['']?.version].some(value => value !== version)) {
      throw new Error('Version mismatch in ' + dir + ' for ' + tag)
    }
  }
  if (!read('docs/releases/' + tag + '.md').trim()) throw new Error('Empty release notes for ' + tag)
  const source = 'FFmpeg-source-electron-' + desktop.devDependencies.electron + '.tar.gz'
  if (!read('xw-code-desktop/THIRD-PARTY-NOTICES.md').includes('/releases/download/' + tag + '/' + source)) {
    throw new Error('Update the desktop FFmpeg source link for ' + tag)
  }
  return { version, tag, rc }
}

if (require.main === module) {
  const plan = releasePlan(path.resolve(__dirname, '../..'), process.argv.includes('--publish') ? {
    publishRc: process.env.PUBLISH_RC,
    stableTag: process.env.STABLE_TAG,
  } : undefined)
  console.log(plan.version)
}

module.exports = { releasePlan }
