import { parse, postprocess, preprocess } from 'micromark'
import type {
  HostFileRead,
  ReadFileOptions,
  RemoteClient,
  WorkspaceEntry,
} from '../lib/types.js'

export interface FileResolveContext {
  workspacePath?: string
  cwd?: string
  /** Extra paths tried before the normal candidates (e.g. sibling directories). */
  preferredPaths?: string[]
  /** The memoized file context belongs to one host's ChatView, even when the client reconnects elsewhere. */
  cacheScope?: object
}

interface CachedCandidate {
  path: string
  expiresAt: number
}

const CANDIDATE_TTL_MS = 60_000
const TOP_LEVEL_TTL_MS = 5 * 60_000
/** Host `workspaceFiles/readBytes` rejects requests above this cap. */
const HOST_READ_CHUNK_BYTES = 2 * 1024 * 1024

class FileCache {
  readonly candidates = new Map<string, CachedCandidate>()
  readonly directories = new Map<string, { entries: WorkspaceEntry[]; expiresAt: number }>()
  readonly inflight = new Map<string, Promise<TopLevelResult>>()
}

const fileCaches = new WeakMap<object, FileCache>()

function cacheFor(scope: object): FileCache {
  let cache = fileCaches.get(scope)
  if (!cache) {
    cache = new FileCache()
    fileCaches.set(scope, cache)
  }
  return cache
}

// Expiry checks on reads alone leave stale directory listings reachable
// forever when the user keeps switching to new sessions.
function cacheResult<T extends { expiresAt: number }>(cache: Map<string, T>, key: string, value: T, limit: number) {
  const now = Date.now()
  for (const [id, entry] of cache) if (entry.expiresAt <= now) cache.delete(id)
  cache.delete(key)
  if (cache.size >= limit) cache.delete(cache.keys().next().value!)
  cache.set(key, value)
}

interface TopLevelResult {
  entries: WorkspaceEntry[]
  error?: string
}

interface FileDebugEntry {
  at: number
  rawPath: string
  workspacePath?: string
  cwd?: string
  candidates: string[]
  candidateErrors: { candidate: string; message: string }[]
  topLevelCount?: number
  topLevelPaths?: string[]
  fallbackCandidates?: string[]
  listDirError?: string
  resolvedPath?: string
  finalError?: string
}

function debugEnabled(): boolean {
  // Regular desktop workspaces can run on loopback. Do not retain the
  // user's file names or directory listings in a global diagnostic buffer.
  if (!import.meta.env?.DEV || typeof window === 'undefined') return false
  try {
    const params = new URLSearchParams(window.location.search)
    return params.get('debugFiles') === '1'
  } catch {
    return false
  }
}

function recordDebug(entry: FileDebugEntry): void {
  if (!debugEnabled()) return
  const scope = window as unknown as { __dshFileDebug?: FileDebugEntry[] }
  const list = scope.__dshFileDebug ?? []
  list.push(entry)
  if (list.length > 60) list.splice(0, list.length - 60)
  scope.__dshFileDebug = list
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

const IMAGE_EXTENSIONS = /\.(png|jpe?g|webp|gif)(?:[?#].*)?$/i
const TEXT_EXTENSIONS = /\.(txt|md|markdown|json|log|ts|tsx|js|jsx|css|html|xml|ya?ml|toml|ini|csv)$/i

/** http(s)/mailto/data/blob/# links stay real links; everything else is a local ref. */
export function isExternalUrl(url: string): boolean {
  const value = url.trim()
  return /^(https?:\/\/|mailto:|tel:|data:|blob:|\/\/|#)/i.test(value)
}

/** Never resolve message URLs against a local file:// desktop workspace. */
export function messageWebAddress(value: string): URL | undefined {
  const raw = value.trim()
  if (!/^(?:https?:)?\/\//i.test(raw)) return
  const protocol = typeof location !== 'undefined' && location.protocol === 'http:' ? 'http:' : 'https:'
  try {
    const url = new URL(raw.startsWith('//') ? protocol + raw : raw)
    if (!url.username && !url.password && (url.protocol === 'http:' || url.protocol === 'https:')) return url
  } catch { /* A malformed address has no actionable target. */ }
}

export function isLocalFileHref(url: string): boolean {
  const value = url.trim()
  if (value === '' || value.startsWith('#')) return false
  return !isExternalUrl(value)
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

/** Strip file://, ./ prefixes, query/hash and normalise separators. */
export function normalizeLocalPath(raw: string): string {
  let value = raw.trim()
  if (value.toLowerCase().startsWith('file://')) {
    value = safeDecode(value.slice('file://'.length))
    value = value.replace(/^\/+/, '')
    // file:///C:/x keeps the drive after removing leading slashes.
  }
  value = safeDecode(value)
  value = value.split('#')[0]?.split('?')[0] ?? value
  value = value.replace(/\\/g, '/')
  while (value.startsWith('./')) value = value.slice(2)
  value = value.replace(/\/{2,}/g, '/')
  return value
}

function isAbsoluteLocal(path: string): boolean {
  return /^[A-Za-z]:\//.test(path) || path.startsWith('/')
}

/** Ordered workspace-relative candidates to try against client.readFile. */
export function fileCandidates(rawPath: string, context: FileResolveContext): string[] {
  const cleaned = normalizeLocalPath(rawPath)
  const candidates: string[] = []
  const add = (candidate: string | undefined): void => {
    if (candidate === undefined) return
    const value = candidate.replace(/^\/+/, '').trim()
    if (value !== '' && !candidates.includes(value)) candidates.push(value)
  }

  const workspace = context.workspacePath !== undefined ? normalizeLocalPath(context.workspacePath) : undefined
  const cwd = context.cwd !== undefined ? normalizeLocalPath(context.cwd) : undefined
  const workspaceBase = workspace?.replace(/\/+$/, '').split('/').pop()?.toLowerCase()

  for (const preferred of context.preferredPaths ?? []) add(normalizeLocalPath(preferred))

  if (!isAbsoluteLocal(cleaned)) add(cleaned)

  if (isAbsoluteLocal(cleaned)) {
    const absolute = cleaned.replace(/^\/+/, '')
    if (workspace !== undefined) {
      const workspaceNormalized = workspace.replace(/^\/+/, '')
      if (absolute.toLowerCase().startsWith(workspaceNormalized.toLowerCase())) {
        add(absolute.slice(workspaceNormalized.length))
      }
    }
    // Absolute path from another workspace root: keep the part after the
    // workspace folder name (e.g. D:/x/xw-code-web/app/a.png -> app/a.png).
    if (workspaceBase !== undefined) {
      const marker = `/${workspaceBase}/`
      const index = absolute.toLowerCase().indexOf(marker)
      if (index >= 0) add(absolute.slice(index + marker.length))
    }
    // Also try the drive-stripped path (workspace-root relative fallback).
    add(absolute.replace(/^[A-Za-z]:\//, ''))
  }

  if (!isAbsoluteLocal(cleaned)) {
    if (workspace !== undefined) add(`${workspace.replace(/\/+$/, '')}/${cleaned}`)
    if (cwd !== undefined) add(`${cwd.replace(/\/+$/, '')}/${cleaned}`)
    if (workspaceBase !== undefined) {
      const prefix = `${workspaceBase}/`
      if (cleaned.toLowerCase().startsWith(prefix)) add(cleaned.slice(prefix.length))
    }
  }

  add(cleaned)
  return candidates
}

/**
 * Image paths mentioned anywhere in assistant text (including inside inline
 * code/backticks). Markdown image sources are excluded so the rendered image is
 * not repeated by the body image gallery.
 */
export function extractImagePathsFromBody(text: string, extraExcludes: string[] = []): string[] {
  // Most replies have no images. Avoid building exclusion lists and scanning
  // long unbroken base64 or log lines for a path on every such message.
  if (!/\.(?:png|jpe?g|gif|webp|svg|bmp|ico|avif)\b/i.test(text)) return []
  const markdownSources = [...text.matchAll(/!\[[^\]]*\]\(([^)\s]+)\)/g)].map(match =>
    normalizeLocalPath(match[1] ?? ''),
  )
  const excluded = new Set(
    [...markdownSources, ...extraExcludes].map(source => normalizeLocalPath(source)).filter(Boolean),
  )
  const paths: string[] = []
  for (const [, candidate] of text.matchAll(BODY_IMAGE_RE)) {
    if (!candidate || candidate.length > 500) continue
    if (isExternalUrl(candidate)) continue
    const normalized = normalizeLocalPath(candidate)
    if (normalized === '' || excluded.has(normalized)) continue
    if (paths.includes(normalized)) continue
    paths.push((' ' + normalized).slice(1))
    if (paths.length >= 6) break
  }
  return paths
}

/** File references already rendered by Markdown need no additional preview below the reply. */
export function bodyOutsideMarkdownLinks(text: string): string {
  if (!text.includes('[') && !text.includes('<')) return text
  const tokens = postprocess(parse().document().write(preprocess()(text, undefined, true)))
  let remaining = ''
  let cursor = 0
  for (const [event, token] of tokens) {
    if (event !== 'enter' || token.start.offset < cursor) continue
    if (token.type !== 'link' && token.type !== 'image' && token.type !== 'definition' && token.type !== 'autolink') continue
    remaining += text.slice(cursor, token.start.offset) + ' '
    cursor = token.end.offset
  }
  return remaining + text.slice(cursor)
}

export function fileName(path: string): string {
  const normalized = normalizeLocalPath(path)
  const parts = normalized.split('/')
  return parts[parts.length - 1] ?? normalized
}

export function isImagePath(path: string): boolean {
  return IMAGE_EXTENSIONS.test(path)
}

export function isTextPath(path: string): boolean {
  return TEXT_EXTENSIONS.test(path)
}

export function mimeForPath(path: string): string {
  const clean = path.split(/[?#]/)[0] ?? path
  if (/\.png$/i.test(clean)) return 'image/png'
  if (/\.jpe?g$/i.test(clean)) return 'image/jpeg'
  if (/\.webp$/i.test(clean)) return 'image/webp'
  if (/\.gif$/i.test(clean)) return 'image/gif'
  if (/\.svg$/i.test(clean)) return 'image/svg+xml'
  if (/\.json$/i.test(clean)) return 'application/json'
  if (/\.md$/i.test(clean)) return 'text/markdown'
  return 'text/plain'
}

export function decodeChunk(data: string) {
  const binary = atob(data)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes
}

export interface ReadFileResult {
  file: Pick<HostFileRead, 'bytes' | 'absolutePath'> & { content: Blob }
  path: string
}

type PreviewReadOptions = ReadFileOptions & { signal?: AbortSignal }

/**
 * Keep only the current base64 range. Blob parts can be joined without
 * building a second contiguous buffer or re-encoding the whole file.
 */
async function readWholeFile(
  client: RemoteClient,
  sessionId: string,
  path: string,
  options?: PreviewReadOptions,
): Promise<ReadFileResult['file']> {
  const signal = options?.signal
  const range = options?.offset !== undefined || options?.length !== undefined
  const chunks: Blob[] = []
  let offset = options?.offset ?? 0
  const length = Math.min(options?.length ?? HOST_READ_CHUNK_BYTES, HOST_READ_CHUNK_BYTES)
  for (let index = 0; index < 64; index += 1) {
    signal?.throwIfAborted()
    const { data, bytes, absolutePath, eof } = await client.readFile(sessionId, path, { offset, length })
    signal?.throwIfAborted()
    const chunk = new Blob([decodeChunk(data)])
    chunks.push(chunk)
    offset += chunk.size
    if (range || eof || chunk.size === 0 || (bytes !== undefined && offset >= bytes)) {
      return { bytes, absolutePath, content: new Blob(chunks, { type: mimeForPath(absolutePath ?? path) }) }
    }
  }
  throw new Error('文件太大，无法完整预览')
}

function relativeForFallback(rawPath: string, context: FileResolveContext): string | undefined {
  const cleaned = normalizeLocalPath(rawPath)
  if (!isAbsoluteLocal(cleaned)) {
    return cleaned === '' ? undefined : cleaned
  }
  const workspace =
    context.workspacePath !== undefined
      ? normalizeLocalPath(context.workspacePath).replace(/^\/+/, '')
      : undefined
  const absolute = cleaned.replace(/^\/+/, '')
  if (workspace !== undefined && absolute.toLowerCase().startsWith(workspace.toLowerCase())) {
    const relative = absolute.slice(workspace.length).replace(/^\/+/, '')
    if (relative !== '') return relative
  }
  if (workspace !== undefined) {
    const base = workspace.replace(/\/+$/, '').split('/').pop()
    if (base !== undefined && base !== '') {
      const marker = `/${base.toLowerCase()}/`
      const index = absolute.toLowerCase().indexOf(marker)
      if (index >= 0) return absolute.slice(index + marker.length)
    }
  }
  const stripped = absolute.replace(/^[A-Za-z]:\//, '')
  return stripped === '' ? undefined : stripped
}

function fallbackRelatives(rawPath: string, context: FileResolveContext): string[] {
  const relatives: string[] = []
  const add = (value: string | undefined): void => {
    if (value === undefined) return
    const normalized = normalizeLocalPath(value).replace(/^\/+/, '')
    if (normalized !== '' && !relatives.includes(normalized)) relatives.push(normalized)
  }
  const cleaned = normalizeLocalPath(rawPath)
  if (!isAbsoluteLocal(cleaned) && !cleaned.includes('/')) {
    for (const preferred of context.preferredPaths ?? []) {
      if (!isAbsoluteLocal(preferred) && preferred.includes('/')) add(preferred)
    }
  }
  add(relativeForFallback(rawPath, context))
  return relatives
}

/** Top-level workspace directories, cached for 5 minutes; one listDir per session. */
async function topLevelDirectories(client: RemoteClient, sessionId: string, cache: FileCache): Promise<TopLevelResult> {
  const cached = cache.directories.get(sessionId)
  if (cached !== undefined && cached.expiresAt > Date.now()) return { entries: cached.entries }
  const inflight = cache.inflight.get(sessionId)
  if (inflight !== undefined) return inflight
  const promise = (async (): Promise<TopLevelResult> => {
    if (typeof client.listDir !== 'function') {
      return { entries: [], error: 'client.listDir is not implemented' }
    }
    try {
      const entries = await client.listDir(sessionId, '.')
      return { entries: entries.filter(entry => entry.isDirectory && entry.path.trim() !== '') }
    } catch (error) {
      return { entries: [], error: errorMessage(error) }
    }
  })()
  cache.inflight.set(sessionId, promise)
  const result = await promise
  cache.inflight.delete(sessionId)
  if (result.entries.length > 0) {
    cacheResult(cache.directories, sessionId, { entries: result.entries, expiresAt: Date.now() + TOP_LEVEL_TTL_MS }, 8)
  }
  return result
}

function isValidationError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return /use a path relative|drive path|url or drive|invalid path|绝对路径|校验|not allowed/i.test(message)
}

function meaningfulHostError(errors: unknown[]): string {
  for (let index = errors.length - 1; index >= 0; index -= 1) {
    const error = errors[index]
    if (!isValidationError(error)) {
      const message = error instanceof Error ? error.message : String(error)
      if (message.trim() !== '') return message
    }
  }
  return '工作区中找不到该文件'
}

/** Read the first candidate that exists, falling back to top-level directories. */
export async function readFileWithCandidates(
  client: RemoteClient,
  sessionId: string,
  rawPath: string,
  context: FileResolveContext,
  options?: PreviewReadOptions,
): Promise<ReadFileResult> {
  const signal = options?.signal
  signal?.throwIfAborted()
  const cache = cacheFor(context.cacheScope ?? client)
  const key = JSON.stringify([sessionId, rawPath, context.workspacePath, context.cwd, context.preferredPaths])
  const errors: unknown[] = []
  const debug: FileDebugEntry = {
    at: Date.now(),
    rawPath,
    workspacePath: context.workspacePath,
    cwd: context.cwd,
    candidates: fileCandidates(rawPath, context),
    candidateErrors: [],
  }
  const tryCandidate = async (path: string, cached = false): Promise<ReadFileResult | undefined> => {
    try {
      const file = await readWholeFile(client, sessionId, path, options)
      signal?.throwIfAborted()
      if (!cached) cacheResult(cache.candidates, key, { path, expiresAt: Date.now() + CANDIDATE_TTL_MS }, 256)
      debug.resolvedPath = path
      recordDebug(debug)
      return { file, path }
    } catch (error) {
      // A cancelled preview says nothing about whether this candidate exists.
      signal?.throwIfAborted()
      if (cached) cache.candidates.delete(key)
      errors.push(error)
      debug.candidateErrors.push({ candidate: path, message: errorMessage(error) })
    }
  }
  const cached = cache.candidates.get(key)
  if (cached !== undefined && cached.expiresAt > Date.now()) {
    const result = await tryCandidate(cached.path, true)
    if (result) return result
  }

  for (const candidate of debug.candidates) {
    const result = await tryCandidate(candidate)
    if (result) return result
  }

  // Last resort: the Host workspace can contain another top-level folder (for
  // example xw-code-web/) while markdown mentions paths relative to it.
  const relatives = fallbackRelatives(rawPath, context)
  if (relatives.length > 0) {
    signal?.throwIfAborted()
    const topLevel = await topLevelDirectories(client, sessionId, cache)
    signal?.throwIfAborted()
    debug.topLevelCount = topLevel.entries.length
    debug.topLevelPaths = topLevel.entries.slice(0, 3).map(entry => entry.path)
    debug.listDirError = topLevel.error
    const fallbackCandidates = relatives.flatMap(relative =>
      topLevel.entries
        .slice(0, 20)
        .map(directory => `${directory.path.replace(/^\/+|\/+$/g, '')}/${relative}`)
        .filter(candidate => !candidate.startsWith('/')),
    )
    debug.fallbackCandidates = fallbackCandidates
    for (const candidate of fallbackCandidates) {
      const result = await tryCandidate(candidate)
      if (result) return result
    }
  } else {
    debug.listDirError = 'relativeForFallback returned undefined'
  }

  const finalError = meaningfulHostError(errors)
  debug.finalError = finalError
  recordDebug(debug)
  throw new Error(`无法读取工作区文件（${rawPath}）：${finalError}`)
}

// Try once per path token, plus Windows drives anywhere in the text. Starting
// again at every character of a long log line made failed matches quadratic.
const IMAGE_PATH_RE = /(?:([a-z]:[\\/])|^|[^\w@.\\/-])([\w@.\\/-]*[\w-]\.(?:png|jpe?g|webp|gif)\b)/gi
// Capture the first image, or consume the whole failed drive/path token so
// its suffixes are never rescanned. Leave a drive letter in `prefixD:/...`
// for the next match. A successful match can still be followed by `/b.gif`.
const BODY_IMAGE_RE =
  /((?:[a-z]:[\\/][^\s"'`<>|]*?|[\w@.\\/-]*?[\w-])\.(?:png|jpe?g|gif|webp|svg|bmp|ico|avif)\b)|[a-z]:[\\/][^\s"'`<>|]*|[\w@.\\/-]+(?!:[\\/])/gi

function* imagePathsIn(value: unknown, depth = 0): Iterable<string> {
  if (depth > 6) return
  if (typeof value === 'string') {
    if (!value.includes('.')) return
    for (const [, drive = '', path] of value.matchAll(IMAGE_PATH_RE)) yield drive + path
  } else if (typeof value === 'object' && value !== null) {
    for (const item of Array.isArray(value) ? value : Object.values(value)) {
      yield* imagePathsIn(item, depth + 1)
    }
  }
}

/** Extract up to 6 local image paths from a tool's card/input/output/text. */
export function extractImagePathsFromMessage(message: {
  toolInput?: string
  toolOutput?: string
  toolCard?: string
  toolDetail?: string
  text?: string
}): string[] {
  let input: unknown = message.toolInput
  if (message.toolInput !== undefined) {
    try {
      input = JSON.parse(message.toolInput)
    } catch {
      // Plain-text tool inputs are scanned directly.
    }
  }
  const paths: string[] = []
  for (const item of [input, message.toolOutput, message.toolCard, message.toolDetail, message.text]) {
    for (const candidate of imagePathsIn(item)) {
      if (isExternalUrl(candidate)) continue
      const normalized = normalizeLocalPath(candidate)
      if (normalized !== '' && !paths.includes(normalized)) {
        // A cached path should not keep its entire tool log alive as a substring.
        paths.push((' ' + normalized).slice(1))
      }
      if (paths.length >= 6) return paths
    }
  }
  return paths
}
