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
}

interface CachedCandidate {
  path: string
  expiresAt: number
}

const CANDIDATE_TTL_MS = 60_000
const TOP_LEVEL_TTL_MS = 5 * 60_000
/** Host `workspaceFiles/readBytes` rejects requests above this cap. */
const HOST_READ_CHUNK_BYTES = 2 * 1024 * 1024
const candidateCache = new Map<string, CachedCandidate>()
const topLevelCache = new Map<string, { entries: WorkspaceEntry[]; expiresAt: number }>()
const topLevelInflight = new Map<string, Promise<TopLevelResult>>()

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
  if (typeof window === 'undefined') return false
  try {
    const params = new URLSearchParams(window.location.search)
    return params.get('debugFiles') === '1' || window.location.hostname === '127.0.0.1'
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
  if (text.trim() === '') return []
  const markdownSources = [...text.matchAll(/!\[[^\]]*\]\(([^)\s]+)\)/g)].map(match =>
    normalizeLocalPath(match[1] ?? ''),
  )
  const excluded = new Set(
    [...markdownSources, ...extraExcludes].map(source => normalizeLocalPath(source)).filter(Boolean),
  )
  const paths: string[] = []
  const matches = text.match(BODY_IMAGE_RE) ?? []
  for (const match of matches) {
    let candidate = match.trim().replace(/^[([{]+/, '').replace(/[)\],.;:!?]+$/, '')
    if (candidate === '' || candidate.length > 500) continue
    if (isExternalUrl(candidate)) continue
    const normalized = normalizeLocalPath(candidate)
    if (normalized === '' || excluded.has(normalized)) continue
    if (paths.includes(normalized)) continue
    paths.push(normalized)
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

function base64ToBytes(base64: string): Uint8Array | undefined {
  try {
    const binary = atob(base64)
    const bytes = new Uint8Array(binary.length)
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
    return bytes
  } catch {
    return undefined
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunkSize = 0x8000
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize))
  }
  return btoa(binary)
}

/**
 * The contract default read length (4MiB) is larger than the Host's 2MiB cap.
 * Read images/text in 2MiB ranges and merge them before returning.
 */
async function readWholeFile(
  client: RemoteClient,
  sessionId: string,
  path: string,
  options?: ReadFileOptions,
): Promise<HostFileRead> {
  if (options?.offset !== undefined || options?.length !== undefined) {
    const length =
      options?.length !== undefined ? Math.min(options.length, HOST_READ_CHUNK_BYTES) : undefined
    return client.readFile(sessionId, path, {
      ...options,
      ...(length !== undefined ? { length } : {}),
    })
  }

  const chunks: Uint8Array[] = []
  let last: HostFileRead | undefined
  let offset = 0
  for (let index = 0; index < 64; index += 1) {
    const file = await client.readFile(sessionId, path, {
      offset,
      length: HOST_READ_CHUNK_BYTES,
    })
    last = file
    const bytes = base64ToBytes(file.data) ?? new Uint8Array()
    chunks.push(bytes)
    offset += bytes.length
    if (file.eof === true || bytes.length === 0) break
    if (file.bytes !== undefined && offset >= file.bytes) break
  }
  if (last === undefined) throw new Error('无法读取文件')
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0)
  const merged = new Uint8Array(total)
  let cursor = 0
  for (const chunk of chunks) {
    merged.set(chunk, cursor)
    cursor += chunk.length
  }
  return { ...last, offset: 0, eof: true, data: bytesToBase64(merged) }
}

export function blobUrlFromBase64(base64: string, mime: string): string | undefined {
  const bytes = base64ToBytes(base64)
  if (bytes === undefined) return undefined
  return URL.createObjectURL(new Blob([bytes as unknown as BlobPart], { type: mime }))
}

export function decodeBase64Text(base64: string): string {
  const bytes = base64ToBytes(base64)
  if (bytes === undefined) return ''
  try {
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes)
  } catch {
    return ''
  }
}

export interface ReadFileResult {
  file: HostFileRead
  path: string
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
async function topLevelDirectories(client: RemoteClient, sessionId: string): Promise<TopLevelResult> {
  const cached = topLevelCache.get(sessionId)
  if (cached !== undefined && cached.expiresAt > Date.now()) return { entries: cached.entries }
  const inflight = topLevelInflight.get(sessionId)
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
  topLevelInflight.set(sessionId, promise)
  const result = await promise
  topLevelInflight.delete(sessionId)
  if (result.entries.length > 0) {
    topLevelCache.set(sessionId, { entries: result.entries, expiresAt: Date.now() + TOP_LEVEL_TTL_MS })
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
  options?: ReadFileOptions,
): Promise<ReadFileResult> {
  const key = [
    sessionId,
    rawPath,
    context.workspacePath ?? '',
    context.cwd ?? '',
    (context.preferredPaths ?? []).join(','),
  ].join('|')
  const errors: unknown[] = []
  const debug: FileDebugEntry = {
    at: Date.now(),
    rawPath,
    workspacePath: context.workspacePath,
    cwd: context.cwd,
    candidates: fileCandidates(rawPath, context),
    candidateErrors: [],
  }
  const cached = candidateCache.get(key)
  if (cached !== undefined && cached.expiresAt > Date.now()) {
    try {
      const file = await readWholeFile(client, sessionId, cached.path, options)
      debug.resolvedPath = cached.path
      recordDebug(debug)
      return { file, path: cached.path }
    } catch (error) {
      errors.push(error)
      debug.candidateErrors.push({ candidate: cached.path, message: errorMessage(error) })
      candidateCache.delete(key)
    }
  }

  for (const candidate of debug.candidates) {
    try {
      const file = await readWholeFile(client, sessionId, candidate, options)
      candidateCache.set(key, { path: candidate, expiresAt: Date.now() + CANDIDATE_TTL_MS })
      debug.resolvedPath = candidate
      recordDebug(debug)
      return { file, path: candidate }
    } catch (error) {
      errors.push(error)
      debug.candidateErrors.push({ candidate, message: errorMessage(error) })
    }
  }

  // Last resort: the Host workspace can contain another top-level folder (for
  // example xw-code-web/) while markdown mentions paths relative to it.
  const relatives = fallbackRelatives(rawPath, context)
  if (relatives.length > 0) {
    const topLevel = await topLevelDirectories(client, sessionId)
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
      try {
        const file = await readWholeFile(client, sessionId, candidate, options)
        candidateCache.set(key, { path: candidate, expiresAt: Date.now() + CANDIDATE_TTL_MS })
        debug.resolvedPath = candidate
        recordDebug(debug)
        return { file, path: candidate }
      } catch (error) {
        errors.push(error)
        debug.candidateErrors.push({ candidate, message: errorMessage(error) })
      }
    }
  } else {
    debug.listDirError = 'relativeForFallback returned undefined'
  }

  const finalError = meaningfulHostError(errors)
  debug.finalError = finalError
  recordDebug(debug)
  throw new Error(`无法读取工作区文件（${rawPath}）：${finalError}`)
}

const IMAGE_PATH_RE = /(?:[A-Za-z]:[\\/]|\/|\.{1,2}\/)?[\w@.\\/-]*[\w-]\.(?:png|jpe?g|webp|gif)\b/gi
const BODY_IMAGE_RE =
  /(?:[A-Za-z]:[\\/][^\s"'`<>|]*?|(?:\.{1,2}\/)?[\w@.\\/-]*?[\w-])\.(?:png|jpe?g|gif|webp|svg|bmp|ico|avif)\b/gi

function collectStrings(value: unknown, out: string[], depth = 0): void {
  if (depth > 6) return
  if (typeof value === 'string') {
    out.push(value)
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, out, depth + 1)
    return
  }
  if (typeof value === 'object' && value !== null) {
    for (const item of Object.values(value)) collectStrings(item, out, depth + 1)
  }
}

function imagePathsIn(text: string | undefined): string[] {
  if (text === undefined || text === '') return []
  const found: string[] = []
  const matches = text.match(IMAGE_PATH_RE)
  if (matches !== null) found.push(...matches)
  return found
}

/** Extract up to 6 local image paths from a tool's card/input/output/text. */
export function extractImagePathsFromMessage(message: {
  toolInput?: string
  toolOutput?: string
  toolCard?: string
  toolDetail?: string
  text?: string
}): string[] {
  const raw: string[] = []
  if (message.toolInput !== undefined) {
    try {
      collectStrings(JSON.parse(message.toolInput), raw)
    } catch {
      raw.push(message.toolInput)
    }
  }
  for (const text of [message.toolOutput, message.toolCard, message.toolDetail, message.text]) {
    if (text !== undefined) raw.push(...imagePathsIn(text))
  }
  const paths: string[] = []
  for (const item of raw) {
    for (const candidate of imagePathsIn(item)) {
      if (isExternalUrl(candidate)) continue
      const normalized = normalizeLocalPath(candidate)
      if (normalized !== '' && !paths.includes(normalized)) paths.push(normalized)
      if (paths.length >= 6) return paths
    }
  }
  return paths
}
