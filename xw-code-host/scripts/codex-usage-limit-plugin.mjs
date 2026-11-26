import { readFileSync } from 'node:fs'

// The pinned runtime otherwise discards these categories in both its RPC
// sanitizer and its live/history Harness projections.
export const codexUsageLimitPlugin = {
  name: 'codex-usage-limit',
  setup(build) {
    build.onLoad({ filter: /[\\/]codex[\\/](?:app-server|virtual-live|virtual-history)\.js$/ }, ({ path }) => {
      const original = readFileSync(path, 'utf8')
      const rpc = path.endsWith('app-server.js')
      const match = rpc
        ? 'function safeUpstreamError(value) {'
        : "return { kind: 'error', error: { message: 'CodeX turn failed.', code: 'codex-turn-failed' } };"
      if (!original.includes(match)) throw new Error('Recheck Codex usage-limit handling for the new Host version')
      const replacement = rpc
        ? match + "\n    if (isRpcUsageLimit(value)) return new CodexAppServerError('CODEX_USAGE_LIMIT_EXCEEDED', usageLimitMessage);"
        : "return usageLimitEndReason(turn) ?? " + match.slice('return '.length)
      const imports = rpc ? 'isRpcUsageLimit, usageLimitMessage' : 'usageLimitEndReason'
      let contents = original.replace(match, replacement)
      if (path.endsWith('virtual-live.js')) {
        const completion = `        if (frame.method === 'turn/completed') {
            const turn = record(params.turn);`
        const terminal = `        const completedTurn = frame.method === 'turn/completed' ? record(params.turn) : undefined;
        if (completedTurn !== undefined && string(completedTurn.id) === follow.usageLimitTurnId)
            return;
        const terminalUsageLimit = frame.method === 'error' && params.willRetry === false && string(params.turnId) === follow.activeTurnId
            ? usageLimitEndReason({ id: params.turnId, error: params.error })
            : undefined;
        if (completedTurn !== undefined || terminalUsageLimit !== undefined) {
            const turn = completedTurn ?? {};`
        const reason = '                reason: turnEndReason(turn),'
        const terminalReason = '                reason: terminalUsageLimit ?? turnEndReason(turn),'
        const clear = '            follow.activeTurnId = undefined;'
        const remember = `            if (terminalUsageLimit !== undefined)
                follow.usageLimitTurnId = string(params.turnId);
            follow.activeTurnId = undefined;`
        if (!contents.includes(completion) || !contents.includes(reason) || !contents.includes(clear)) {
          throw new Error('Recheck terminal Codex usage-limit handling for the new Host version')
        }
        contents = contents.replace(completion, terminal).replace(reason, terminalReason).replace(clear, remember)
      }
      return { contents: `import { ${imports} } from '../../../../src/codex-usage-limit.mjs';\n` + contents }
    })
  },
}
