// The manifest contains evidence, never shell commands. Keep the executable
// plan here, independent of an individual regression's description.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const read = name => readFileSync(join(root, name), 'utf8').replaceAll('\r\n', '\n')
const manifest = JSON.parse(read('docs/regressions.json'))
const options = new Set(process.argv.slice(2))
for (const option of options) assert(['--history', '--write', '--run', '--unit'].includes(option), 'Unknown option ' + option)
const seen = new Set()
const sources = new Map()
const commits = new Set()
let references = 0
const fullHistory = options.has('--history')
  ? execFileSync('git', ['rev-list', 'HEAD'], { cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }).trim().split('\n')
  : null

const markdown = [
  '# XW Code 回归清单', '',
  '本页由 [regressions.json](regressions.json) 生成。每项包含用户遇到的问题、预期行为、测试和历史依据。带“对照”的提交表示修复前的基线。早期 RC.2–7 的记录来自最早导入的代码快照。', '',
  '按 [测试说明](../CONTRIBUTING.md#回归清单) 执行测试。链接用于定位断言，不能证明测试通过。安装、系统权限、真机和实际 Agent 交互需在相应环境单独验收。', '',
]
function historyLink(hash) {
  assert(/^[0-9a-f]{7,40}$/.test(hash), 'Invalid SHA ' + hash)
  if (fullHistory) assert.equal(fullHistory.filter(sha => sha.startsWith(hash)).length, 1, 'Unknown or ambiguous SHA ' + hash)
  commits.add(hash)
  return '[' + hash + '](https://github.com/wang48/xwcode/commit/' + hash + ')'
}
assert(Array.isArray(manifest) && manifest.length, 'Empty regression list')
for (const { id, history, baseline, problem, expected, checks, manual } of manifest) {
  assert(/^[a-z0-9]+(-[a-z0-9]+)*$/.test(id) && !seen.has(id), 'Duplicate or invalid regression ' + id)
  seen.add(id)
  assert(Array.isArray(history) && (history.length || baseline), id + ' needs commit history or a baseline')
  assert([problem, expected, ...(manual === undefined ? [] : [manual])].every(value =>
    typeof value === 'string' && value.trim()), id + ' needs a problem and expected behavior')
  assert(Array.isArray(checks) && checks.length && new Set(checks).size === checks.length, id + ' needs distinct checks')
  const links = new Set()
  for (const check of checks) {
    const sep = check.indexOf('#')
    const file = check.slice(0, sep)
    const marker = check.slice(sep + 1)
    assert(sep > 0 && marker.trim() && /^xw-code-[a-z-]+\/(app\/)?(scripts|verify|test|Tests)\/[\w.-]+\.(cjs|mjs|ts|swift)$/.test(file), id + ' invalid check ' + check)
    if (!sources.has(file)) sources.set(file, read(file))
    const body = sources.get(file)
    assert(body.includes(marker) && body.indexOf(marker) === body.lastIndexOf(marker), id + ' missing or ambiguous test ' + check)
    links.add('[' + file.split('/').at(-1) + '](../' + file + ')')
    references++
  }
  const revisions = history.length ? history.map(historyLink).join('、') : '对照 ' + historyLink(baseline)
  markdown.push('## ' + id, '', problem, '', '**验收**　' + expected, '')
  if (manual) markdown.push('**复测**　' + manual, '')
  markdown.push(revisions + ' · ' + [...links].join(' · '), '')
}
const output = 'docs/REGRESSIONS.md'
if (options.has('--write')) writeFileSync(join(root, output), markdown.join('\n'))
else assert(read(output) === markdown.join('\n'), 'Update the regression guide with node scripts/regressions.mjs --write')
console.log('Regression index OK: ' + seen.size + ' cases, ' + references + ' references in ' + sources.size + ' files' +
  (fullHistory ? ', ' + commits.size + ' verified commits' : '') + '. No tests executed by the index check.')

function run(directory, ...args) {
  const cwd = resolve(root, directory)
  console.log('\n[' + directory + '] ' + args.join(' '))
  const npm = args[0] === 'npm'
  // All npm arguments below are constants. Avoid interpolating paths into cmd.
  const win = process.platform === 'win32'
  const command = npm ? (win ? 'cmd.exe' : 'npm') : process.execPath
  const params = npm && win ? ['/d', '/c', ...args] : args.slice(1)
  const child = spawnSync(command, params, { cwd, stdio: 'inherit', env: { ...process.env, DSH_DESKTOP_VERIFY_SANDBOX: '1' } })
  if (child.error) throw child.error
  if (child.status !== 0) process.exit(child.status ?? 1)
}
if (options.has('--unit') || options.has('--run')) {
  for (const project of ['xw-code-web/app', 'xw-code-host', 'xw-code-desktop']) {
    if (project !== 'xw-code-desktop') run(project, 'npm', 'run', 'check')
    run(project, 'npm', 'test')
  }
}
if (options.has('--run')) {
  run('xw-code-web/app', 'npm', 'run', 'build')
  run('xw-code-host', 'npm', 'run', 'build:standalone')
  run('xw-code-desktop', 'npm', 'run', 'prepare')
  run('xw-code-web', 'npm', 'run', 'verify')
  run('xw-code-web', 'node', 'scripts/e2e-pwa-shell.mjs')
  run('xw-code-web', 'node', 'scripts/e2e-selfhost-upgrade.mjs')
  run('xw-code-desktop', 'npm', 'run', 'audit:distribution', '--', '--require-resources')
  if (process.platform === 'win32') run('xw-code-desktop', 'npm', 'run', 'verify')
  else console.log('Windows desktop integration requires a Windows runner.')
  console.log('Review platform, installer, live Agent and manual checks separately in docs/REGRESSIONS.md.')
}
