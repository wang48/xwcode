import { readFileSync } from 'node:fs'
import { reuseStdoutBuffers } from './acp-stdio-plugin.mjs'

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
        ? match + "\n    if (isRpcUsageLimit(value)) return new CodexAppServerError('CODEX_USAGE_LIMIT_EXCEEDED', usageLimitMessage);" +
          "\n    if (value?.message === 'goals feature is disabled') return new CodexAppServerError('CODEX_GOALS_DISABLED', '请在主机 Codex 配置的 [features] 中启用 goals，重启主机后重试。');" +
          "\n    if (value?.code === -32601 || /unknown variant [`']thread\\/(?:(?:queue|goal)\\/|settings\\/update)/i.test(value?.message ?? '')) return new CodexAppServerError('METHOD_NOT_FOUND', 'Codex method is unavailable.');"
        : "return usageLimitEndReason(turn) ?? " + match.slice('return '.length)
      const imports = rpc ? 'isRpcUsageLimit, usageLimitMessage' : 'usageLimitEndReason'
      let contents = original.replace(match, replacement)
      if (rpc) contents = reuseStdoutBuffers(contents, 'Codex')
      if (path.endsWith('virtual-history.js')) {
        // itemEvents is also used for settled messages in the live Harness projection.
        const originalText = 'const text = itemText(item);'
        const userMessage = "if (type === 'userMessage')"
        const append = 'const eventSeq = append(event.type, event.data,'
        if (!contents.includes(append)) throw new Error('Recheck native Codex sent times for the new Host version')
        // Legacy event.time also falls back to the thread creation or read time.
        // Keep ordering intact and expose only a trustworthy send time separately.
        contents = contents.replace(append, `if (event.type === 'user/message') {
                    event.data.sentAt = normalizeTime(item.createdAt) ||
                        (itemIndex === 0 && item.type === 'userMessage' ? normalizeTime(turn.startedAt) : 0);
                }
                ${append}`)
        if (!contents.includes(originalText) || !contents.includes(userMessage)) throw new Error('Recheck native Codex question projection for the new Host version')
        contents = "import { codexAgentMessageText, isAcceptedCodexSteer } from '@dsh-remote/client-core';\n" +
          contents.replace(userMessage, "if (type === 'userMessage' || isAcceptedCodexSteer(item))").replace(originalText,
          "const text = type === 'agentMessage' ? codexAgentMessageText(itemText(item) ?? '', item.questions) : itemText(item);")
      }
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
