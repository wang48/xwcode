import assert from 'node:assert/strict'
import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { projectCodexProjects, projectCodexThreads } from '../src/agent-runtimes/codex.ts'
import { codexAppServerCandidates } from '../src/util/proc.ts'

test('Windows Host finds the registered desktop Codex before a stale CLI outside the app PATH', async t => {
  const home = await mkdtemp(join(tmpdir(), 'xw-codex-store-'))
  t.after(() => rm(home, {recursive:true, force:true}))
  const env = { ProgramFiles: home, USERPROFILE: home, PATH: home }
  const names = ['OpenAI.Codex_26.9.1.0_x64__2p2nqsd0c76g0', 'OpenAI.Codex_26.10.1.0_x64__2p2nqsd0c76g0',
    'OpenAI.Codex_99.0.0.0_x64__otherpublisher', 'OpenAI.Codex_27.0.0.0_x64__2p2nqsd0c76g0']
  const registry = () => names.map(name => 'HKEY_CURRENT_USER\\Packages\\' + name).join('\r\n')
  const paths = names.map(name => join(home, 'WindowsApps', name, 'app', 'resources', 'codex.exe'))
  for (const cli of paths.slice(0, 3)) {
    await mkdir(dirname(cli), {recursive:true})
    await writeFile(cli, '')
  }
  const old = join(home, 'codex.exe')
  await writeFile(old, '')
  assert.deepEqual(codexAppServerCandidates('codex', [old], env, 'win32', registry), [paths[1], paths[0], old, 'codex'])
  assert.deepEqual(codexAppServerCandidates('codex', [], env, 'win32', () => ''), [old, 'codex'])
  const unexpected = () => assert.fail('explicit configuration should not enumerate packages')
  assert.deepEqual(codexAppServerCandidates(old, [], env, 'win32', unexpected), [old])
  assert.deepEqual(codexAppServerCandidates('codex', [], {...env, CODEX_APP_RUNTIME_CLI_PATH:old}, 'win32', unexpected), [old, 'codex'])
})

test('Mac Host uses the installed Codex app before another CLI on PATH and honors explicit overrides', async t => {
  const home = await mkdtemp(join(tmpdir(), 'xw-codex-app-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const shell = join(home, 'bin')
  const app = join(home, 'Applications', 'Codex.app', 'Contents', 'Resources')
  await mkdir(shell, { recursive: true })
  await mkdir(app, { recursive: true })
  const shellCli = join(shell, 'codex')
  const appCli = join(app, 'codex')
  await writeFile(shellCli, '', { mode: 0o755 })
  await writeFile(appCli, '', { mode: 0o755 })
  const cli = join(app, 'codex-cli')
  await mkdir(cli)
  const manifestCli = join(cli, 'codex-native')
  await writeFile(manifestCli, '', { mode: 0o755 })
  await writeFile(join(cli, 'codex-package.json'), JSON.stringify({ entrypoint: 'codex-native' }))
  const upstreamBundle = join(home, 'chatgpt-cli')
  await writeFile(upstreamBundle, '', { mode: 0o755 })
  const env = { HOME: home, PATH: shell }
  const bundled = [upstreamBundle, 'codex']
  const candidates = codexAppServerCandidates('codex', bundled, env, 'darwin')
  assert.deepEqual(candidates.filter(candidate => candidate.startsWith(home) || candidate === 'codex'),
    [manifestCli, appCli, upstreamBundle, shellCli, 'codex'])
  assert.deepEqual(codexAppServerCandidates(shellCli, bundled, env, 'darwin'), [shellCli])
  assert.equal(codexAppServerCandidates('codex', bundled, { ...env, CODEX_APP_RUNTIME_CLI_PATH: shellCli }, 'darwin')[0], shellCli)
  assert.equal(codexAppServerCandidates('codex', bundled, { HOME: home, PATH: '' }, 'darwin')[0], manifestCli)
})

test('Codex usage reads only typed counters of the authorized rollout and follows appends', async t => {
  const { readCodexRolloutSnapshot } = await import(new URL('../src/codex-usage.mjs', import.meta.url).href)
  const home = await mkdtemp(join(tmpdir(), 'codex-usage-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const id = '00000000-0000-4000-8000-000000000001'
  const name = 'rollout-example-' + id + '.jsonl'
  const dir = join(home, 'sessions')
  await mkdir(dir)
  const file = join(dir, name)
  const cache = new Map()
  const snapshot = () => readCodexRolloutSnapshot(id, file, home, cache)
  const read = async () => (await snapshot())?.usage
  const record = (tokens: number) => JSON.stringify({ type: 'event_msg', payload: { type: 'token_count',
    info: { total_token_usage: { total_tokens: tokens, input_tokens: 10, cached_input_tokens: 5, output_tokens: 2 },
      last_token_usage: { total_tokens: 4 }, model_context_window: 100, ignored: 'private' } } })
  await writeFile(file, JSON.stringify({ type: 'response_item', payload: { type: 'token_count' } }) + '\n')
  assert.equal(await read(), undefined)
  const originalRevision = (await snapshot()).revision
  assert.equal((await snapshot()).revision, originalRevision)
  await appendFile(file, record(12) + '\n' + record(14).slice(0, 16))
  const usage = await read()
  assert.notEqual((await snapshot()).revision, originalRevision)
  assert.equal(usage.total.totalTokens, 12)
  assert.equal(usage.last.totalTokens, 4)
  assert.equal(usage.modelContextWindow, 100)
  assert.ok(!JSON.stringify(usage).includes('private'))
  assert.equal(await read(), usage)
  await appendFile(file, record(14).slice(16) + '\n')
  assert.equal((await read()).total.totalTokens, 14)
  await appendFile(file, '{"type":"event_msg","payload":{"type":"token_count","info":null}}\n')
  assert.equal((await read()).total.totalTokens, 14)
  const outside = join(home, name)
  await writeFile(outside, record(99))
  assert.equal(await readCodexRolloutSnapshot(id, outside, home, cache), undefined)
  assert.equal(await readCodexRolloutSnapshot(id.replace(/1$/, '2'), file, home, cache), undefined)
  await writeFile(file, '{}\n')
  assert.equal(await read(), undefined)
})

test('projectCodexThreads maps thread/list rows and skips invalid entries', () => {
  const threads = projectCodexThreads({
    data: [
      { id: 't1', name: 'First', cwd: '/repo', updatedAt: 1_700_000_000, status: { type: 'idle' } },
      { id: 't2', preview: 'preview text' },
      { nope: true },
    ],
    nextCursor: 'cursor',
  })
  assert.equal(threads.length, 2)
  assert.equal(threads[0]?.threadId, 't1')
  assert.equal(threads[0]?.title, 'First')
  assert.equal(threads[0]?.status, 'idle')
  assert.equal(threads[0]?.updatedAt, 1_700_000_000_000)
  assert.equal(threads[1]?.preview, 'preview text')
})

test('projectCodexProjects maps project/list roots', () => {
  const projects = projectCodexProjects({
    data: [
      { id: 'p1', name: 'Repo', roots: [{ path: '/repo' }, { path: '/repo2' }, { bad: true }] },
      { id: 'p2' },
    ],
  })
  assert.deepEqual(projects, [
    { projectId: 'p1', name: 'Repo', roots: ['/repo', '/repo2'] },
    { projectId: 'p2', roots: [] },
  ])
})
