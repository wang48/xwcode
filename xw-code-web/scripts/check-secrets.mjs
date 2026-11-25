// Review the files Git could publish. Only paths and pattern names are reported.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: import.meta.dirname, encoding: 'utf8' }).trim()
const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean)
const signatures = [
  ['API key', /\bsk-[A-Za-z0-9_-]{24,}/],
  ['private key', /-----BEGIN (?:RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE KEY-----/],
  ['GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})/],
  ['npm token', /\bnpm_[A-Za-z0-9]{36,}\b/],
  ['Slack token', /\bxox[baprs]-[A-Za-z0-9-]{20,}/],
  ['AWS access key ID', /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/],
]
const privateFile = /^(?:\.env(?:\..*)?|credentials\.json|desktop-status\.json|.*\.(?:key|pfx|p12|sqlite(?:-shm|-wal)?|jsonl|log))$/i
let findings = 0
let checked = 0
for (const file of files) {
  const full = path.join(root, file)
  if (!fs.existsSync(full) || !fs.lstatSync(full).isFile()) continue
  checked++
  if (privateFile.test(path.basename(file)) && !path.basename(file).endsWith('.example')) {
    console.error(`[review] local data or credential file: ${file}`)
    findings++
  }
  const bytes = fs.readFileSync(full)
  if (bytes.includes(0)) continue
  const content = bytes.toString('utf8')
  for (const [name, pattern] of signatures) {
    if (pattern.test(content)) {
      console.error(`[review] ${name}: ${file}`)
      findings++
    }
  }
}
if (findings) process.exitCode = 1
else console.log(`[review] ${checked} Git candidate files checked; no matches for the configured patterns.`)
