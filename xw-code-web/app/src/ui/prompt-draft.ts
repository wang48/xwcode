import { MAX_PROMPT_IMAGES, MAX_PROMPT_IMAGE_BYTES, MAX_PROMPT_TOTAL_BYTES, PROMPT_IMAGE_TYPES, type PromptImage, type RemoteHostInfo, type SessionInfo } from '../lib/types.js'
import { randomUuid } from '../lib/identity.js'
import { codexImageMediaType } from '../vendor/client-core/codex-client.js'
import { imageThumbnail } from './image-thumbnail.js'

// Local previews follow the lifetime of their draft. Never add preview data
// to the PromptImage sent over the wire, or keep object URLs across accounts.
const thumbnails = new WeakMap<PromptImage, string>()
export function draftImagePreview(image: PromptImage) {
  return thumbnails.get(image) ?? `data:${image.mediaType};base64,${image.data}`
}

export function draftHostScope(host: RemoteHostInfo) {
  return JSON.stringify([host.deviceId, host.membershipId, host.identityKey])
}

interface DraftValue {
  draftId?: string
  text: string
  images: PromptImage[]
  queueEdit?: { itemId: string; revision: string; text: string }
  reading: boolean
  sending: boolean
  imageError: string
}

export class PromptDraft {
  private value: DraftValue = { text: '', images: [], reading: false, sending: false, imageError: '' }
  private listeners = new Set<() => void>()
  private imports = Promise.resolve()
  private pendingFiles = 0
  snapshot = () => this.value
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  update(change: Partial<DraftValue>) {
    const previous = this.value
    this.value = { ...previous, ...change }
    // Explicitly clearing the last text or attachment ends an uncertain send.
    if (!previous.sending && (previous.text || previous.images.length) && !this.value.text && !this.value.images.length) {
      this.value.draftId = randomUuid()
    }
    this.listeners.forEach(listener => listener())
  }

  // Snapshot the clipboard during the paste event. Both lists can describe
  // the same files, and some clipboard providers only populate items.
  paste(clipboard: DataTransfer): boolean {
    const listed = Array.from(clipboard.files)
    const items = Array.from(clipboard.items).filter(item => item.kind === 'file')
    const fromItems = items.flatMap(item => item.getAsFile() ?? [])
    const files = fromItems.length > listed.length ? fromItems : listed
    if (!files.length) {
      if (!items.length && !/^file:\/\/.*\.(?:png|jpe?g|gif|webp)$/im.test(clipboard.getData('text/uri-list'))) return false
      this.update({ imageError: '剪贴板未提供图片内容，请用「+」选择图片文件。' })
      return true
    }
    void this.addFiles(files)
    // Suppress file-manager labels and paths, but allow a real text caption
    // to be pasted normally at the cursor. Never open a path from text.
    const text = clipboard.getData('text/plain').trim()
    return !text || text.split(/\r?\n/).every(line =>
      /^file:\/\//i.test(line) || files.some(file => line.split(/[\\/]/).pop() === file.name))
  }

  addFiles(files: File[]) {
    if (!files.length) return Promise.resolve()
    if (this.value.images.length + this.pendingFiles + files.length > MAX_PROMPT_IMAGES) {
      this.update({ imageError: `每条消息最多添加 ${MAX_PROMPT_IMAGES} 张图片` })
      return Promise.resolve()
    }
    // Rapid pastes share the count/byte budget and retain their input order.
    this.pendingFiles += files.length
    this.update({ reading: true, imageError: '' })
    this.imports = this.imports.then(() => this.importFiles(files))
    return this.imports
  }

  private async importFiles(files: File[]) {
    try {
      const existing = this.value.images
      if (files.some(file => !file.size || file.size > MAX_PROMPT_IMAGE_BYTES)) {
        throw new Error(`请选择非空且不超过 ${MAX_PROMPT_IMAGE_BYTES / 1048576} MB 的图片`)
      }
      const bytes = existing.reduce((sum, {data}) => sum + data.length * 3 / 4 - (data.match(/=*$/)?.[0].length ?? 0), 0)
      if (files.reduce((sum, file) => sum + file.size, bytes) > MAX_PROMPT_TOTAL_BYTES) {
        throw new Error(`图片合计不能超过 ${MAX_PROMPT_TOTAL_BYTES / 1048576} MB`)
      }
      const images: PromptImage[] = []
      for (const file of files) images.push(await readImage(file))
      this.update({ images: [...this.value.images, ...images] })
    } catch (error) {
      this.update({ imageError: error instanceof Error ? error.message : '读取图片失败，请重新选择' })
    } finally {
      this.pendingFiles -= files.length
      this.update({ reading: this.pendingFiles > 0 })
    }
  }
}

function dataUrl(file: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = reader.onabort = () => reject(new Error('读取图片失败，请重新选择'))
    reader.readAsDataURL(file)
  })
}

async function readImage(file: File): Promise<PromptImage> {
  // Files from Finder and Explorer may have an empty or generic MIME type.
  const mediaType = codexImageMediaType(new Uint8Array(await file.slice(0, 32).arrayBuffer()))
  if (!mediaType || !(PROMPT_IMAGE_TYPES as readonly string[]).includes(mediaType)) {
    throw new Error('请选择 PNG、JPEG、WebP 或 GIF 图片')
  }
  const original = file.slice(0, file.size, mediaType)
  let thumbnail: Blob | undefined
  try {
    thumbnail = await imageThumbnail(original, 192)
  } catch {
    throw new Error('图片无法打开，请重新复制或选择其他图片。')
  }
  const src = await dataUrl(original)
  const image = { name: file.name || '粘贴的图片', mediaType, data: src.slice(src.indexOf(',') + 1) }
  if (thumbnail) thumbnails.set(image, await dataUrl(thumbnail))
  return image
}

// A Claude UUID can reappear in another worktree after a catalog refresh.
// Keep the original draft across a CLI → Code handoff within the same project.
function draftKey(hostId?: string, session?: string | SessionInfo) {
  if (typeof session === 'object') {
    if (session.backend === 'claude') return JSON.stringify([hostId, session.sessionId, session.workspaceId, session.cwd])
    session = session.sessionId
  }
  return JSON.stringify([hostId, session])
}

// One store per signed-in account. Files stay in memory only.
export class PromptDrafts {
  private drafts = new Map<string, PromptDraft>()
  private unindexed = new Map<string, Map<string, SessionInfo>>()
  private pairings = new Map<string, string>()
  private pendingListener?: (pending: boolean) => void
  private reported?: boolean
  bindHost(deviceId: string, pairing: string) {
    const previous = this.pairings.get(deviceId)
    if (previous !== undefined && previous !== pairing) this.forgetHost(deviceId)
    this.pairings.set(deviceId, pairing)
  }
  forgetHost(deviceId: string) {
    const pairing = this.pairings.get(deviceId)
    if (pairing === undefined) return
    this.pairings.delete(deviceId)
    this.unindexed.delete(pairing)
    // Retire only inaccessible drafts. Switching or disconnecting keeps the same pairing.
    const prefix = JSON.stringify([pairing]).slice(0, -1) + ','
    for (const key of this.drafts.keys()) if (key.startsWith(prefix)) this.drafts.delete(key)
    this.reportPending()
  }
  watchPending(listener: (pending: boolean) => void) {
    this.pendingListener = listener
    this.reported = undefined
    this.reportPending()
    return () => { this.pendingListener = undefined }
  }
  private reportPending = () => {
    if (!this.pendingListener) return
    const pending = [...this.drafts.values()].some(draft => {
      const { text, images, reading, sending, queueEdit } = draft.snapshot()
      return Boolean(text || images.length || reading || sending || queueEdit)
    })
    if (pending !== this.reported) {
      this.reported = pending
      this.pendingListener(pending)
    }
  }
  get(hostId?: string, session?: string | SessionInfo) {
    const key = draftKey(hostId, session)
    let draft = this.drafts.get(key)
    if (!draft) {
      draft = new PromptDraft()
      this.drafts.set(key, draft)
      draft.subscribe(this.reportPending)
    }
    return draft
  }
  // Some hosts omit new threads until their first turn. Keep the sidebar
  // entries for the same lifetime and pairing as the in-memory drafts.
  unindexedSessions(scope: string) {
    let rows = this.unindexed.get(scope)
    if (!rows) {
      rows = new Map()
      this.unindexed.set(scope, rows)
    }
    return rows
  }
  // Prepare locally, then commit only after a fresh catalog confirms the original DSH agent.
  prepareHandoff(source: RemoteHostInfo, target: RemoteHostInfo, sessionId: string) {
    const from = draftHostScope(source)
    const to = draftHostScope(target)
    const draft = this.get(from, sessionId)
    const value = draft.snapshot()
    return () => {
      if (source.deviceId === target.deviceId || this.pairings.get(source.deviceId) !== from ||
          this.get(from, sessionId).snapshot() !== value || value.reading || value.sending) {
        throw new Error('草稿或连接已变化，请重新选择主机。')
      }
      const destination = this.get(to, sessionId)
      const existing = destination.snapshot()
      if (existing.text || existing.images.length || existing.reading || existing.sending) {
        throw new Error('目标主机已有草稿，已保留两边的内容。请先处理目标主机的草稿。')
      }
      destination.update({ text: value.text, images: value.images, imageError: value.imageError })
      draft.update({ text: '', images: [], imageError: '' })
    }
  }
  // A branch may take two network round trips. Only transfer the draft the
  // reader actually chose, never a later edit or a new submission.
  prepareFork(host: RemoteHostInfo, source: string) {
    const scope = draftHostScope(host)
    const value = this.get(scope, source).snapshot()
    if (value.reading || value.sending || value.queueEdit) throw new Error('还有附件或消息正在处理，请稍后再试。')
    return (destination: string) => {
      if (!destination.trim() || destination === source) throw new Error('主机未返回新的分支，草稿已保留。')
      if (this.pairings.get(host.deviceId) !== scope || this.get(scope, source).snapshot() !== value) {
        throw new Error('分支已创建，但草稿或连接已变化，未移动草稿。')
      }
      const existing = this.get(scope, destination).snapshot()
      if (existing.text || existing.images.length || existing.reading || existing.sending || existing.queueEdit) {
        throw new Error('目标分支已有草稿，已保留两边的内容。')
      }
      this.moveToSession(scope, source, destination)
    }
  }
  moveToSession(hostId: string | undefined, source: string | undefined, destination: string | SessionInfo) {
    const draft = this.get(hostId, source)
    this.drafts.set(draftKey(hostId, destination), draft)
    this.drafts.delete(draftKey(hostId, source))
    this.reportPending()
  }
}
