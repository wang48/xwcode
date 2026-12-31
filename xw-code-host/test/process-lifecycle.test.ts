import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { EventEmitter, once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import test from 'node:test'
import { JsonRpcPeer } from '../src/agent-runtimes/jsonrpc.ts'
import { killChild } from '../src/util/proc.ts'

test('a probe that ignores SIGTERM is reaped after its JSON-RPC peer closes', { skip: process.platform === 'win32' }, async t => {
  const child = spawn(process.execPath, ['-e', `
    process.on('SIGTERM', () => {})
    process.send('ready')
    setInterval(() => {}, 1000)
  `], { stdio: ['pipe', 'pipe', 'pipe', 'ipc'], windowsHide: true })
  const exited = once(child, 'exit')
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await exited
  })
  await once(child, 'message', { signal: AbortSignal.timeout(5000) })
  const peer = new JsonRpcPeer(child, { label: 'probe' })
  peer.close()
  assert.equal(child.killed, true)
  killChild(child)
  const result = await Promise.race([exited, delay(3500, undefined, { ref: false }).then(() => 'still running')])
  assert.deepEqual(result, [null, 'SIGKILL'])
})

function syntheticChild() {
  const signals: string[] = []
  const child = Object.assign(new EventEmitter(), {
    exitCode: null as number | null, signalCode: null as NodeJS.Signals | null, killed: false,
    kill(signal: string) { signals.push(signal); child.killed = true; return true },
  })
  return { child, asChild: child as unknown as ChildProcess, signals }
}

test('repeated cleanup keeps one escalation and stops it when the child exits', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { child, asChild, signals } = syntheticChild()
  killChild(asChild)
  killChild(asChild)
  assert.deepEqual(signals, ['SIGTERM'])
  assert.equal(child.listenerCount('exit'), 1)
  child.signalCode = 'SIGTERM'
  child.emit('exit', null, 'SIGTERM')
  t.mock.timers.tick(2001)
  assert.deepEqual(signals, ['SIGTERM'])
  assert.equal(child.listenerCount('exit'), 0)
  killChild(asChild)
  assert.deepEqual(signals, ['SIGTERM'])
})

test('an already signalled live child still receives one forced termination', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { child, asChild, signals } = syntheticChild()
  child.killed = true
  killChild(asChild)
  killChild(asChild)
  t.mock.timers.tick(2001)
  assert.deepEqual(signals, ['SIGKILL'])
  child.signalCode = 'SIGKILL'
  child.emit('exit', null, 'SIGKILL')
  assert.equal(child.listenerCount('exit'), 0)
})
