#!/usr/bin/env node
/**
 * Standalone Host daemon CLI (Phase 1: local, read-only agent access).
 *
 *   node --experimental-transform-types src/cli.ts list
 *   node --experimental-transform-types src/cli.ts detect [--json] [--latest] [--backend id]
 *   node --experimental-transform-types src/cli.ts serve [--port 0|N] [--token-path file]
 *   node --experimental-transform-types src/cli.ts install <id> [--upgrade] [--dry-run] [--yes]
 *   node --experimental-transform-types src/cli.ts sessions <codex|claude> [--json] [--limit N] [--skip-acp]
 *   node --experimental-transform-types src/cli.ts claude-adapter [--install] [--dry-run] [--yes]
 */
import { detectClaudeAdapter, installClaudeAdapter, readClaudeSessions } from './agent-runtimes/claude.ts'
import { readCodexSessions } from './agent-runtimes/codex.ts'
import { detectAgents } from './agents/inventory.ts'
import { formatCommand, manageAgent } from './agents/manage.ts'
import { listAgentDefinitions, planAgentAction } from './agents/registry.ts'
import { HOST_VERSION, startServer } from './server.ts'

const argv = process.argv.slice(2)
const command = argv[0] ?? 'help'
const flags = new Set(argv.filter(token => token.startsWith('--')))
const positionals = argv.slice(1).filter(token => !token.startsWith('--'))

function flagValue(name: string, fallback?: string): string | undefined {
  const index = argv.indexOf(name)
  if (index >= 0) return argv[index + 1]
  const inline = argv.find(token => token.startsWith(`${name}=`))
  return inline === undefined ? fallback : inline.slice(name.length + 1)
}

function printHelp(): void {
  console.log(`XW Code Host CLI (v${HOST_VERSION})

  list                            Show the agent registry (names/capabilities/commands)
  detect [--json] [--latest]      Detect local agents and versions (read-only)
  serve [--port 0|N] [--token-path FILE]
                                  Start the loopback HTTP API (127.0.0.1 only)
  install <id> [--upgrade] [--dry-run] [--yes]
                                  Run the official install/upgrade command
                                  (dry-run prints it; without --yes nothing runs)
  sessions <codex|claude> [--json] [--limit N] [--skip-acp]
                                  Read real sessions (read-only)
  claude-adapter [--install] [--dry-run] [--yes]
                                  Detect/install the local Claude ACP adapter
  help

Without --yes nothing is installed. The daemon never runs sudo and never
modifies agent config/data or the DSH profile.`)
}

async function main(): Promise<void> {
  if (command === 'list' || command === 'agents') {
    for (const definition of listAgentDefinitions()) {
      const installable = Object.keys(definition.install ?? {}).length > 0
      console.log(`${definition.backend.padEnd(12)} ${definition.name.padEnd(20)} ${definition.capability.padEnd(28)} ${installable ? 'installable' : 'detect-only'}`)
      console.log(`  bins: ${definition.binaries.join(', ')}${definition.npmPackage === undefined ? '' : `   npm: ${definition.npmPackage}`}`)
      if (definition.notes !== undefined) console.log(`  note: ${definition.notes}`)
    }
    return
  }

  if (command === 'detect') {
    const latest = flags.has('--latest')
    const backend = flagValue('--backend')
    let statuses = await detectAgents({ includeLatest: latest })
    if (backend !== undefined) statuses = statuses.filter(status => status.backend === backend)
    if (flags.has('--json')) {
      console.log(JSON.stringify({ items: statuses }, null, 2))
      return
    }
    for (const status of statuses) {
      const version = status.version === undefined ? '-' : status.version
      const latestSuffix = status.latest !== undefined && status.latest !== status.version ? ` (latest ${status.latest})` : ''
      console.log(`${status.backend.padEnd(12)} ${status.status.padEnd(10)} ${version.padEnd(12)}${latestSuffix} ${status.path ?? ''}`)
      if (status.reason !== undefined && status.status !== 'installed') console.log(`  reason: ${status.reason}`)
    }
    const claudeAdapter = detectClaudeAdapter()
    console.log(`\nclaude ACP adapter: ${claudeAdapter.installed ? `installed (${claudeAdapter.version ?? 'unknown version'}) ${claudeAdapter.entry ?? ''}` : 'not installed (install with: claude-adapter --install --yes)'}`)
    return
  }

  if (command === 'serve') {
    const port = Number.parseInt(flagValue('--port', '0') ?? '0', 10)
    const tokenPath = flagValue('--token-path')
    const host = await startServer({
      port: Number.isSafeInteger(port) ? port : 0,
      ...(tokenPath === undefined ? {} : { tokenPath }),
    })
    console.log(`XW Code Host listening on ${host.url} (loopback only)`)
    console.log(`token file: ${host.tokenPath}`)
    console.log('endpoints: GET /health, GET /agents, GET /agents/:id/sessions, POST /agents/:id/install|upgrade (SSE)')
    const shutdown = (): void => {
      void host.close().then(() => process.exit(0))
    }
    process.once('SIGINT', shutdown)
    process.once('SIGTERM', shutdown)
    return
  }

  if (command === 'install') {
    const backend = positionals[0]
    if (backend === undefined) throw new Error('install requires an agent id (see `list`).')
    const action = flags.has('--upgrade') ? 'upgrade' as const : 'install' as const
    const plan = planAgentAction(backend, action)
    console.log(`plan (${action}): ${formatCommand(plan)}`)
    if (plan.command.note !== undefined) console.log(`note: ${plan.command.note}`)
    if (flags.has('--dry-run')) {
      console.log('dry-run: nothing was executed.')
      return
    }
    if (!flags.has('--yes')) {
      throw new Error('Refusing to execute without --yes (re-run with --yes to confirm).')
    }
    const result = await manageAgent(backend, action, {
      confirm: true,
      onLine: line => console.log(line),
    })
    if (result.code !== 0) throw new Error(`\`${formatCommand(result.plan)}\` exited with code ${result.code ?? 'null'}.`)
    console.log(`done: ${action} ${backend}.`)
    return
  }

  if (command === 'sessions') {
    const backend = positionals[0]
    if (backend !== 'codex' && backend !== 'claude') throw new Error('sessions requires `codex` or `claude`.')
    const limit = Number.parseInt(flagValue('--limit', '10') ?? '10', 10)
    if (backend === 'codex') {
      const result = await readCodexSessions({ limit: Number.isSafeInteger(limit) ? limit : 10 })
      if (flags.has('--json')) { console.log(JSON.stringify(result, null, 2)); return }
      console.log(`codex app-server initialized=${result.initialized} binary=${result.binary} catalog=${result.catalogSource} threads=${result.threads.length} projects=${result.projects.length} (${result.elapsedMs} ms)`)
      for (const thread of result.threads) {
        console.log(`  ${thread.threadId}  ${thread.updatedAt === undefined ? '-' : new Date(thread.updatedAt).toISOString()}  ${thread.title ?? thread.preview ?? ''}  ${thread.cwd ?? ''}`)
      }
      for (const warning of result.warnings) console.log(`  warning: ${warning}`)
      return
    }
    const result = await readClaudeSessions({
      loadLimit: Number.isSafeInteger(limit) ? Math.min(limit, 5) : 3,
      ...(flags.has('--skip-acp') ? { skipAcp: true } : {}),
    })
    if (flags.has('--json')) { console.log(JSON.stringify(result, null, 2)); return }
    console.log(`claude ACP adapter installed=${result.adapter.installed} initialized=${result.initialized} sessions=${result.sessions.length} loaded=${result.loadedSessions ?? 0} (${result.elapsedMs} ms)`)
    if (result.loginRequired !== undefined) console.log(`login required: ${result.loginRequired}`)
    for (const session of result.sessions) {
      console.log(`  ${session.sessionId}  ${session.source}  ${session.title ?? ''}  ${session.cwd ?? ''}${session.textChars === undefined ? '' : `  chars=${session.textChars}`}`)
    }
    for (const warning of result.warnings) console.log(`  warning: ${warning}`)
    return
  }

  if (command === 'claude-adapter') {
    const adapter = detectClaudeAdapter()
    console.log(adapter.installed
      ? `claude ACP adapter installed: ${adapter.entry ?? ''} (${adapter.version ?? 'unknown version'})`
      : `claude ACP adapter missing; install plan: ${adapter.install.command} ${adapter.install.args.join(' ')}`)
    if (!flags.has('--install')) return
    if (flags.has('--dry-run')) {
      console.log('dry-run: nothing was executed.')
      return
    }
    if (!flags.has('--yes')) throw new Error('Refusing to install without --yes (re-run with --yes to confirm).')
    const result = await installClaudeAdapter({ confirm: true, onLine: line => console.log(line) })
    if (result.code !== 0) throw new Error(`adapter install exited with code ${result.code ?? 'null'}.`)
    console.log('claude ACP adapter installed locally under .work-agents (never global).')
    return
  }

  if (command === 'help' || flags.has('--help')) {
    printHelp()
    return
  }
  printHelp()
  process.exitCode = 2
}

main().catch(error => {
  console.error(`error: ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
})
