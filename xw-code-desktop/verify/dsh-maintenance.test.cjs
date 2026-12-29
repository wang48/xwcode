const assert = require('node:assert/strict')
const fs = require('node:fs')
const test = require('node:test')
const vm = require('node:vm')
const { createDshMaintenance } = require('../src/dsh-maintenance.cjs')
const { createHostStarter } = require('../src/host-lifecycle.cjs')

function fixture() {
  const state = { server: {}, host: { spawnfile: 'old.exe' }, active: true, ready: true }
  const runtime = { executable: 'new.exe', cli: 'new/cli.js' }
  const prompts = [], launches = []
  const start = createHostStarter({
    currentServer: () => state.server,
    stop: () => { state.host = null; state.active = false },
    launch: async options => {
      const dsh = await control.runtimeForStart(options)
      launches.push(dsh)
      state.active = Boolean(dsh && !state.fallback)
      state.host = { spawnfile: state.active ? dsh.executable : process.execPath }
      return { mode: 'real', health: { harness: state.active } }
    },
    onError: assert.fail,
  })
  const control = createDshMaintenance({
    current: () => state,
    confirm: async prompt => { prompts.push(prompt); return { response: await state.answer } },
    probe: async () => state.detected, restart: start,
  })
  state.answer = 1
  state.detected = runtime
  return { state, runtime, prompts, launches, control, change: next => control.setPaused(next, () => {}) }
}

test('pause and resume each require confirmation, restart only the Host and re-detect Harness', async () => {
  const { state, control, prompts, launches, change, runtime } = fixture()
  const server = state.server
  state.answer = 0
  await change(true)
  assert.equal(control.snapshot().paused, false)
  assert.deepEqual(launches, [])
  state.answer = 1
  await change(true)
  assert.equal(control.snapshot().paused, true)
  assert.equal(await control.runtimeForStart(), null, 'ordinary Host retries must keep DSH paused')
  assert.deepEqual(launches, [null])
  state.answer = 0
  await change(false)
  assert.deepEqual(launches, [null])
  state.answer = 1
  await change(false)
  assert.equal(control.snapshot().paused, false)
  assert.equal(await control.runtimeForStart(), runtime)
  assert.deepEqual(launches, [null, runtime])
  assert.equal(server, state.server)
  assert.equal(prompts.length, 4)
  for (const prompt of prompts) {
    assert.match(prompt.detail, /Codex.*短暂断开.*任务可能中断/)
    assert.equal(prompt.defaultId, 0)
    assert.equal(prompt.cancelId, 0)
    assert.equal(prompt.buttons[0], '取消')
  }
})

test('a busy, switched or unauthorized settings request cannot restart a Host', async () => {
  const { state, control, launches, change } = fixture()
  const answer = Promise.withResolvers()
  state.answer = answer.promise
  const pending = change(true)
  assert.equal(control.snapshot().enabled, false)
  await assert.rejects(change(true), /状态已变化/)
  state.host = { spawnfile: 'replacement.exe' }
  answer.resolve(1)
  await assert.rejects(pending, /已变化/)
  await assert.rejects(control.setPaused(true, () => { throw new Error('closed') }), /closed/)
  state.ready = false
  await assert.rejects(change(true), /状态已变化/)
  assert.deepEqual(launches, [])
  assert.equal(control.snapshot().paused, false)
})

test('a missing, incompatible or failed desktop runtime stays paused without silently switching to CLI', async () => {
  const { state, runtime, launches, control, change } = fixture()
  await change(true)
  for (const detected of [undefined, { executable: process.execPath, cli: 'npm/bin.js' }]) {
    state.detected = detected
    await assert.rejects(change(false), /未检测到/)
    assert.deepEqual(launches, [null])
  }
  state.detected = runtime
  state.fallback = true
  await assert.rejects(change(false), /启动失败/)
  assert.equal(control.snapshot().paused, true)
  assert.equal(control.snapshot().enabled, true)
})

test('settings follow the current Host and suppress repeated pause clicks', async () => {
  const markup = fs.readFileSync(require.resolve('../src/server-manager.html'), 'utf8')
  const source = fs.readFileSync(require.resolve('../src/settings-dsh.js'), 'utf8')
  const button = {}, status = {}, calls = []
  const result = Promise.withResolvers()
  const context = {
    el(id) {
      assert.ok(markup.includes('id="' + id + '"'))
      return id === 'toggle-dsh' ? button : status
    },
    run: fn => fn(),
    bridge: { setDshPaused: paused => { calls.push(paused); return result.promise } },
    refresh: () => context.renderDsh({ phase: 'ready', dsh: { paused: true, enabled: true } }),
  }
  vm.runInNewContext(source, context)
  const live = { phase: 'ready', dsh: { active: true, enabled: true } }
  context.renderDsh({ phase: 'ready', dsh: { active: true, isolated: true } })
  assert.match(status.textContent, /可更新原应用/)
  context.renderDsh({ phase: 'ready', dsh: { copyFailed: true } })
  assert.match(status.textContent, /磁盘空间/)
  context.renderDsh(live)
  assert.match(status.textContent, /更新前请先暂停/)
  assert.equal(button.textContent, '暂停 DSH')
  const pending = button.onclick()
  context.renderDsh(live)
  assert.equal(button.disabled, true)
  await button.onclick()
  result.resolve()
  await pending
  assert.deepEqual(calls, [true])
  assert.equal(button.textContent, '恢复 DSH')
  assert.match(status.textContent, /已暂停/)
  await button.onclick()
  assert.deepEqual(calls, [true, false])
  context.renderDsh({ phase: 'stopped', dsh: { active: false, enabled: false } })
  assert.equal(button.hidden, true)
})
