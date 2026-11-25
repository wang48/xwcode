import { spawn } from 'node:child_process'
import path from 'node:path'
import { devRuntime } from './dev-runtime.mjs'

const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE

const child = spawn(await devRuntime(), ['.', ...process.argv.slice(2)], {
  cwd: path.resolve(import.meta.dirname, '..'), env, stdio: 'inherit',
})
child.on('error', error => { console.error(error.message); process.exitCode = 1 })
child.on('exit', (code, signal) => {
  if (code !== 0) console.error('Electron 已退出：', signal ?? code)
  process.exitCode = code === 0 ? 0 : 1
})
