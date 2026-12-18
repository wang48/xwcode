const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const { resolveClaudeExecutable, resolveNodeExecutable } = require('../src/claude-runtime.cjs')

function fixture(t) {
  const root = path.resolve('test-home')
  const files = new Set()
  t.mock.method(fs, 'existsSync', file => files.has(file))
  t.mock.method(fs, 'statSync', file => {
    if (!files.has(file)) throw new Error('ENOENT')
    return { isFile: () => true }
  })
  function install(...parts) {
    const file = path.join(root, ...parts)
    files.add(file)
    return file
  }
  return { root, install }
}

test('Claude and Node prefer existing overrides and ignore missing ones', t => {
  const { root, install } = fixture(t)
  const cli = install('bin', 'claude')
  const node = install('bin', 'node')
  const env = {
    PATH: path.join(root, 'bin'),
    CLAUDE_CODE_EXECUTABLE: install('Custom CLI', 'claude'),
    DSH_HOST_CLAUDE_NODE: install('Custom Node', 'node'),
  }
  const options = { env, home: root, platform: 'darwin' }
  assert.equal(resolveClaudeExecutable(options), env.CLAUDE_CODE_EXECUTABLE)
  assert.equal(resolveNodeExecutable(options), env.DSH_HOST_CLAUDE_NODE)
  env.CLAUDE_CODE_EXECUTABLE = env.DSH_HOST_CLAUDE_NODE = path.join(root, 'missing')
  assert.equal(resolveClaudeExecutable(options), cli)
  assert.equal(resolveNodeExecutable(options), node)
})

test('Windows searches each PATH entry and its npm package before global npm', t => {
  const { root, install } = fixture(t)
  const npmBinary = path.join('node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe')
  const env = { APPDATA: root, PATH: [path.join(root, 'first'), path.join(root, 'next')].join(path.delimiter) }
  const options = { env, home: root, platform: 'win32' }
  install('.local', 'bin', 'claude.exe')
  const globalCli = install('npm', npmBinary)
  assert.equal(resolveClaudeExecutable(options), globalCli)
  const second = install('next', 'claude.exe')
  assert.equal(resolveClaudeExecutable(options), second)
  const packaged = install('first', npmBinary)
  assert.equal(resolveClaudeExecutable(options), packaged)
  const native = install('first', 'claude.exe')
  assert.equal(resolveClaudeExecutable(options), native)
})

test('Claude checks both home locations and reports a missing CLI', t => {
  const { root, install } = fixture(t)
  const options = { env: {}, home: root, platform: 'darwin' }
  assert.equal(resolveClaudeExecutable(options), '')
  const legacy = install('.claude', 'local', 'claude')
  assert.equal(resolveClaudeExecutable(options), legacy)
  const local = install('.local', 'bin', 'claude')
  assert.equal(resolveClaudeExecutable(options), local)
})

test('Node skips the current executable and falls back to it only after searching PATH', t => {
  const { root, install } = fixture(t)
  const execPath = install('self', 'node.exe')
  const env = { PATH: [path.dirname(execPath), path.join(root, 'system')].join(path.delimiter) }
  const options = { env, execPath, platform: 'win32' }
  assert.equal(resolveNodeExecutable(options), execPath)
  const system = install('system', 'node.exe')
  assert.equal(resolveNodeExecutable(options), system)
})
