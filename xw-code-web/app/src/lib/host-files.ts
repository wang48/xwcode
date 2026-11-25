/**
 * Host workspace file reads (markdown images / local file links).
 *
 * The Host exposes the official read-only file viewer endpoint
 * `workspaceFiles/readBytes` over `harness.remote.call`. On a real Host 0.6.4:
 *
 *   payload: { args: {
 *     workspaceFileScopeId: <sessionId>,   // NOT `sessionId` (args-invalid!)
 *     path: '<workspace-relative path>',
 *     range: { offset, length },             // length capped at 2 MiB per read
 *   } }
 *   result: { ok: true, value: {
 *     absolutePath, version, bytes, offset, data: <base64>, eof,
 *   } }
 *
 * `bytes` is the whole file size and `eof` marks the last range: callers that
 * need a larger file must loop with `{ offset: offset + <decoded bytes>, length }`
 * until `eof` (this layer keeps the single-RPC semantics and never loops
 * automatically).
 *
 * `path` MUST be workspace-relative: the Host rejects absolute paths,
 * URL-like paths, `..` traversal and NUL bytes with `WORKSPACE_PATH_DENIED`.
 * This module validates the same constraints locally so the UI gets a readable
 * error before an RPC, and parses the reply defensively.
 *
 * Only types are imported here: pure and unit-tested offline.
 *
 * The same module also maps `workspaceFiles/list`, used by the UI to resolve
 * markdown-relative paths that are missing a workspace prefix (the transcript
 * may say `app/verify-e2e/06-chat.png` while the file is
 * `xw-code-web/app/verify-e2e/06-chat.png` in the workspace root).
 */
import type { HostFileRead, ReadFileOptions, WorkspaceEntry } from './types.js'

/**
 * Host-side per-read cap (`MAX_READ_BYTES` in the Host bridge). A larger range
 * is rejected by the Host (`... exceed the 2097152 byte cap`), so the value is
 * enforced locally too; read bigger files in chunks via `offset`.
 */
export const MAX_HOST_FILE_READ_BYTES = 2 * 1024 * 1024
/** @deprecated use {@link MAX_HOST_FILE_READ_BYTES}. */
export const MAX_FILE_READ_BYTES = MAX_HOST_FILE_READ_BYTES
export const DEFAULT_FILE_READ_LENGTH = MAX_HOST_FILE_READ_BYTES

export interface ReadFileInput {
  sessionId: string
  path: string
  offset: number
  length: number
}

/** Validate + normalize `readFile` input; throws readable Errors. */
export function validateReadFileInput(
  sessionId: unknown,
  path: unknown,
  options?: ReadFileOptions,
): ReadFileInput {
  if (typeof sessionId !== 'string' || sessionId.trim().length === 0) {
    throw new Error('A session id is required to read a workspace file.')
  }
  if (typeof path !== 'string' || path.trim().length === 0) {
    throw new Error('A workspace-relative file path is required.')
  }
  const normalizedPath = path.trim()
  assertWorkspaceRelativePath(normalizedPath)
  const offset = options?.offset ?? 0
  if (!Number.isSafeInteger(offset) || offset < 0) {
    throw new Error('The file read offset must be a non-negative integer.')
  }
  const length = options?.length ?? DEFAULT_FILE_READ_LENGTH
  if (!Number.isSafeInteger(length) || length <= 0) {
    throw new Error('The file read length must be a positive integer.')
  }
  if (length > MAX_HOST_FILE_READ_BYTES) {
    throw new Error(`A single file read is limited to ${MAX_HOST_FILE_READ_BYTES} bytes. Read the rest with a larger offset and the same length.`)
  }
  return { sessionId: sessionId.trim(), path: normalizedPath, offset, length }
}

/** The `workspaceFiles/readBytes` args object (workspaceFileScopeId, not sessionId). */
export function buildReadFileArgs(input: ReadFileInput): Record<string, unknown> {
  return {
    workspaceFileScopeId: input.sessionId,
    path: input.path,
    range: { offset: input.offset, length: input.length },
  }
}

/**
 * Validate the value returned by `workspaceFiles/readBytes`.
 *
 * Accepts both the raw `{ ok, value }` envelope (as returned by
 * `harness.remote.call`) and the already-unwrapped value (as returned by
 * `RemoteTypertGateway.call`), including a nested `value.value` shape.
 */
export function parseHostFileRead(raw: unknown, requestedPath: string): HostFileRead {
  let value = raw
  if (isRecord(value) && typeof value.ok === 'boolean') {
    if (value.ok !== true) throw envelopeError(value.error)
    value = value.value
  }
  if (isRecord(value) && isRecord(value.value) && !('data' in value)) {
    // Some Host versions wrap the file payload one level deeper.
    value = value.value
  }
  if (!isRecord(value)) throw new Error('The Host returned an invalid file read result.')
  // The raw `harness.remote.call` reply carries base64 in `data`; the
  // `RemoteTypertGateway` wrapper restores binary fields to Uint8Array, so both
  // shapes are accepted and the contract always exposes base64.
  const data = base64Data(value.data)
  if (data === undefined) throw new Error('The Host returned an invalid file read result.')
  const offset = numberField(value.offset)
  if (offset === undefined || !Number.isSafeInteger(offset ?? -1) || offset < 0) {
    throw new Error('The Host returned an invalid file read offset.')
  }
  const bytes = numberField(value.bytes)
  if (value.bytes !== undefined && (bytes === undefined || bytes < 0)) {
    throw new Error('The Host returned an invalid file size.')
  }
  let eof = value.eof
  if (eof === undefined) {
    // Defensive fallback: a single range read reaching the reported file size
    // is at EOF when the Host omitted the flag.
    eof = bytes === undefined ? false : offset >= bytes
  }
  if (typeof eof !== 'boolean') throw new Error('The Host returned an invalid file EOF marker.')
  return {
    path: typeof value.path === 'string' && value.path.length > 0 ? value.path : requestedPath,
    ...(typeof value.absolutePath === 'string' && value.absolutePath.length > 0 ? { absolutePath: value.absolutePath } : {}),
    ...(bytes === undefined ? {} : { bytes }),
    offset,
    eof,
    data,
  }
}

/**
 * Validate input, run the read through `execute(endpoint, args)` and parse the
 * reply. Errors from `execute` (Host denials, transport failures) propagate
 * unchanged for the caller to map with `toReadableError`.
 *
 * This is a single `workspaceFiles/readBytes` call (max
 * {@link MAX_HOST_FILE_READ_BYTES} per call). Callers that need a bigger file
 * must loop: start at offset 0, add the decoded data length to `offset`, and
 * repeat while `eof` is false.
 */
export async function executeHostFileRead(
  execute: (endpoint: string, args: Record<string, unknown>) => Promise<unknown>,
  sessionId: unknown,
  path: unknown,
  options?: ReadFileOptions,
): Promise<HostFileRead> {
  const input = validateReadFileInput(sessionId, path, options)
  const result = await execute('workspaceFiles/readBytes', buildReadFileArgs(input))
  return parseHostFileRead(result, input.path)
}

// --- workspace directory listing (`workspaceFiles/list`) --------------------

export interface ListDirInput {
  sessionId: string
  /** Normalized workspace-relative directory path (`. ` for the root). */
  path: string
}

/**
 * Normalize a directory path to the workspace-relative form used by the Host:
 * forward slashes, no `./` prefix, no duplicate/duplicate trailing slashes and
 * `.` for the root. Absolute paths, URLs/drive letters, `..` and NUL are
 * rejected (the Host would reject them with `WORKSPACE_PATH_DENIED`).
 */
export function normalizeWorkspaceDirPath(path: unknown): string {
  if (path === undefined || path === null) return '.'
  if (typeof path !== 'string') throw new Error('A workspace-relative directory path is required.')
  let value = path.trim().replaceAll('\\', '/')
  if (value.includes('\0')) throw new Error('The workspace directory path is invalid.')
  if (value.startsWith('/')) throw new Error('Use a path relative to the workspace, not an absolute path.')
  if (/^[a-z][a-z\d+.-]*:/iu.test(value)) throw new Error('Use a path relative to the workspace, not a URL or drive path.')
  value = value.replace(/^(?:\.\/)+/u, '').replace(/\/{2,}/gu, '/').replace(/\/+$/u, '')
  const segments = value.split('/').filter(segment => segment.length > 0 && segment !== '.')
  if (segments.some(segment => segment === '..')) {
    throw new Error('The workspace directory path must not contain "..".')
  }
  return segments.length === 0 ? '.' : segments.join('/')
}

/** Validate + normalize `listDir` input; throws readable Errors. */
export function validateListDirInput(sessionId: unknown, path: unknown = '.'): ListDirInput {
  if (typeof sessionId !== 'string' || sessionId.trim().length === 0) {
    throw new Error('A session id is required to list a workspace directory.')
  }
  return { sessionId: sessionId.trim(), path: normalizeWorkspaceDirPath(path) }
}

/** The `workspaceFiles/list` args object (workspaceFileScopeId, not sessionId). */
export function buildListDirArgs(input: ListDirInput): Record<string, unknown> {
  return { workspaceFileScopeId: input.sessionId, path: input.path }
}

/**
 * Map a `workspaceFiles/list` reply to `WorkspaceEntry[]`.
 *
 * Accepts the raw `{ok, value}` envelope, an unwrapped value and a nested
 * `value.value`; `path` is composed as `<parent>/<name>` (just `<name>` at the
 * workspace root) with forward slashes, `isDirectory = type === 'directory'`.
 */
export function parseWorkspaceEntries(raw: unknown, parentPath: unknown = '.'): WorkspaceEntry[] {
  const parent = normalizeWorkspaceDirPath(parentPath)
  let value = raw
  if (isRecord(value) && typeof value.ok === 'boolean') {
    if (value.ok !== true) throw envelopeError(value.error)
    value = value.value
  }
  if (isRecord(value) && isRecord(value.value) && !('entries' in value)) {
    value = value.value
  }
  if (!isRecord(value) || !Array.isArray(value.entries)) {
    throw new Error('The Host returned an invalid directory listing.')
  }
  const entries: WorkspaceEntry[] = []
  for (const entry of value.entries) {
    if (!isRecord(entry)) continue
    const name = typeof entry.name === 'string' ? entry.name.trim().replaceAll('\\', '/') : ''
    if (name.length === 0 || name === '.' || name === '..' || name.includes('/')) continue
    const size = numberField(entry.size)
    entries.push({
      name,
      path: parent === '.' ? name : `${parent}/${name}`,
      isDirectory: entry.type === 'directory',
      ...(size === undefined || size < 0 ? {} : { size }),
    })
  }
  return entries
}

/**
 * Validate input, run the listing through `execute(endpoint, args)` and map the
 * reply. Errors from `execute` propagate for `toReadableError` mapping.
 */
export async function executeHostListDir(
  execute: (endpoint: string, args: Record<string, unknown>) => Promise<unknown>,
  sessionId: unknown,
  path: unknown = '.',
): Promise<WorkspaceEntry[]> {
  const input = validateListDirInput(sessionId, path)
  const result = await execute('workspaceFiles/list', buildListDirArgs(input))
  return parseWorkspaceEntries(result, input.path)
}

function assertWorkspaceRelativePath(path: string): void {
  if (path.includes('\0')) throw new Error('The workspace file path is invalid.')
  if (path.startsWith('/') || path.startsWith('\\')) {
    throw new Error('Use a path relative to the workspace, not an absolute path.')
  }
  if (/^[a-z][a-z\d+.-]*:/iu.test(path)) {
    throw new Error('Use a path relative to the workspace, not a URL or drive path.')
  }
  const segments = path.replaceAll('\\', '/').split('/')
  if (segments.some(segment => segment === '..')) {
    throw new Error('The workspace file path must not contain "..".')
  }
}

function envelopeError(error: unknown): Error {
  const record = isRecord(error) ? error : {}
  const message = typeof record.message === 'string' && record.message.length > 0
    ? record.message
    : 'The Host rejected the workspace request.'
  const code = typeof record.code === 'string' ? record.code : undefined
  return Object.assign(new Error(message), code === undefined ? {} : { code })
}

function numberField(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/**
 * Normalize the file payload to base64:
 *   - a string is already the raw Host base64 payload;
 *   - a `Uint8Array`/`ArrayBuffer` comes back from the gateway's binary restore
 *     step and is re-encoded for the `data:` URL the UI builds.
 */
function base64Data(value: unknown): string | undefined {
  if (typeof value === 'string') return value
  if (value instanceof Uint8Array) return bytesToBase64(value)
  if (value instanceof ArrayBuffer) return bytesToBase64(new Uint8Array(value))
  return undefined
}

function bytesToBase64(bytes: Uint8Array): string {
  // Chunked so large (up to 4 MiB) reads never blow the argument/stack limit.
  const chunkSize = 0x8000
  let binary = ''
  for (let offset = 0; offset < bytes.byteLength; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize))
  }
  return btoa(binary)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
