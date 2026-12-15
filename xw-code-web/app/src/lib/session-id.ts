import type { AgentBackend } from './types.js'

const BACKEND_PREFIXES: readonly AgentBackend[] = [
  'codex',
  'cursor',
  'claude',
  'opencode',
  'pi',
  'antigravity',
  'hermes',
]

/** Backend inferred from a session/workspace id prefix (`claude:` → `claude`). */
export function sessionBackendFromId(sessionId: string): AgentBackend {
  const backend = splitAgentSessionId(sessionId).backend
  return backend ?? 'harness'
}

/** Split `<backend>:<nativeId>`; native ids without a known prefix stay Harness. */
export function splitAgentSessionId(sessionId: string): { backend?: AgentBackend; nativeId: string } {
  for (const backend of BACKEND_PREFIXES) {
    const prefix = `${backend}:`
    if (sessionId.startsWith(prefix)) {
      const nativeId = sessionId.slice(prefix.length)
      if (nativeId.length > 0) return { backend, nativeId }
    }
  }
  return { nativeId: sessionId }
}
