// The current application owns the shutdown decision. Exit only after the
// helper acknowledges the candidate, as main.js does on "restart to update".
const fs = require('node:fs')
const path = require('node:path')
const { applyWindowsUpdate, getWindowsUpdateTarget } = require('../src/windows-update.cjs')

async function main() {
  const plan = JSON.parse(process.env.XW_TEST_UPDATE)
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
