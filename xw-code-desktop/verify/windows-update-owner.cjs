// The current application owns the shutdown decision. Exit only after the
// helper acknowledges the candidate, as main.js does on "restart to update".
const fs = require('node:fs')
const path = require('node:path')

function loadUpdater(plan) {
  if (!plan.packaged) return require('../src/windows-update.cjs')
  // In ELECTRON_RUN_AS_NODE mode, Node's loaders need physical files. Test
  // the exact helper and installer script shipped inside this running build.
  const { extractFile } = require('@electron/asar')
  const archive = path.join(path.dirname(process.execPath), 'resources', 'app.asar')
  const folder = fs.mkdtempSync(path.join(plan.userData, 'packaged-helper-'))
  for (const file of ['windows-update.cjs', 'windows-update.ps1']) {
    fs.writeFileSync(path.join(folder, file), extractFile(archive, path.join('src', file)))
  }
  return require(path.join(folder, 'windows-update.cjs'))
}

async function main() {
  const plan = JSON.parse(process.env.XW_TEST_UPDATE)
  const { applyWindowsUpdate, getWindowsUpdateTarget } = loadUpdater(plan)
  const target = await getWindowsUpdateTarget({
    execPath: plan.executable, env: process.env, arch: process.arch,
  })
  if (target?.kind !== plan.kind || target.executable.toLowerCase() !== plan.executable.toLowerCase()) {
    throw new Error('Incorrect update target: ' + JSON.stringify(target))
  }
  delete process.env.ELECTRON_RUN_AS_NODE
  await applyWindowsUpdate({ ...plan, target })
  fs.writeFileSync(path.join(plan.userData, 'armed'), 'ready')
}

main().catch(error => {
  fs.writeFileSync(path.join(JSON.parse(process.env.XW_TEST_UPDATE).userData, 'owner-error'), String(error.stack))
  process.exitCode = 1
})
