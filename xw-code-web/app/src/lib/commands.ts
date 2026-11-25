/**
 * Host slash-command helpers (`commands/execute`).
 *
 * The vendored `HarnessAlphaClient.sessionExecuteCommand()` already performs the
 * official `commands/execute` call (adding the version-dependent
 * `submittedAttachments`/`images` field itself), so this module only adds:
 *   - local input validation (an empty session id / command must not reach the
 *     Host as an RPC),
 *   - validation of the Host's `{ kind, text }` reply,
 *   - a thin injectable executor so the mapping can be unit-tested offline.
 *
 * Only types are imported; `connection.ts` wires the real alpha client in.
 */
import type { CommandResult } from './types.js'

export interface ValidatedCommand {
  sessionId: string
  line: string
}

/** Validate and normalize slash-command input; throws a readable Error. */
export function validateCommandInput(sessionId: unknown, line: unknown): ValidatedCommand {
  if (typeof sessionId !== 'string' || sessionId.trim().length === 0) {
    throw new Error('A session id is required to run a command.')
  }
  if (typeof line !== 'string' || line.trim().length === 0) {
    throw new Error('Cannot run an empty command.')
  }
  return { sessionId: sessionId.trim(), line: line.trim() }
}

/** Validate the `{ kind: 'success' | 'error', text? }` reply from the Host. */
export function normalizeCommandResult(raw: unknown): CommandResult {
  if (!isRecord(raw) || (raw.kind !== 'success' && raw.kind !== 'error')) {
    throw new Error('The Host returned an invalid command result.')
  }
  return {
    kind: raw.kind,
    ...(typeof raw.text === 'string' && raw.text.length > 0 ? { text: raw.text } : {}),
  }
}

/**
 * Validate input, run the command through `execute` and normalize its reply.
 * Errors from `execute` (e.g. the Host not supporting `commands/execute`) are
 * propagated unchanged for the caller to map with `toReadableError`.
 */
export async function executeHostCommand(
  execute: (sessionId: string, line: string) => Promise<unknown>,
  sessionId: unknown,
  line: unknown,
): Promise<CommandResult> {
  const input = validateCommandInput(sessionId, line)
  return normalizeCommandResult(await execute(input.sessionId, input.line))
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
