import { CodexAppServerClient } from '../vendor/ds-harness-remote/dist/codex/app-server.js'
import { withStdioJsonLines } from './stdio-jsonl.mjs'

// Match the pinned App Server's JSONL limit.
const maxLineBytes = 288 * 1024 * 1024

export class StdioCodexAppServerClient extends withStdioJsonLines(
  CodexAppServerClient, 'CODEX_RESPONSE_TOO_LARGE', 'Codex App Server emitted an oversized JSONL message.',
) {
  constructor(binary, logger, spawnAppServer, limit = maxLineBytes) {
    super(limit, binary, logger, spawnAppServer)
  }
}
