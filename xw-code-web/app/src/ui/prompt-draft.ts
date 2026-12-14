import { MAX_PROMPT_IMAGES, MAX_PROMPT_IMAGE_BYTES, MAX_PROMPT_TOTAL_BYTES, PROMPT_IMAGE_TYPES, type PromptImage, type RemoteHostInfo } from '../lib/types.js'

export function draftHostScope(host: RemoteHostInfo) {
  return JSON.stringify([host.deviceId, host.membershipId, host.identityKey])
}

interface DraftValue {
  text: string
  images: PromptImage[]
  reading: boolean
  sending: boolean
  imageError: string
}

export class PromptDraft {
  private value: DraftValue = { text: '', images: [], reading: false, sending: false, imageError: '' }
  private listeners = new Set<() => void>()
  snapshot = () => this.value
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  update(change: Partial<DraftValue>) {
    this.value = { ...this.value, ...change }
    this.listeners.forEach(listener => listener())
  }

  async addFiles(files: File[]) {
    if (files.length === 0 || this.value.reading || this.value.sending) return
    this.update({ reading: true, imageError: '' })
    try {
      const existing = this.value.images
      if (existing.length + files.length > MAX_PROMPT_IMAGES) throw new Error(`每条消息最多添加 ${MAX_PROMPT_IMAGES} 张图片`)
      if (files.some(file => !(PROMPT_IMAGE_TYPES as readonly string[]).includes(file.type))) {
        throw new Error('请选择 PNG、JPEG、WebP 或 GIF 图片')
      }
      if (files.some(file => !file.size || file.size > MAX_PROMPT_IMAGE_BYTES)) {
        throw new Error(`请选择非空且不超过 ${MAX_PROMPT_IMAGE_BYTES / 1048576} MB 的图片`)
      }
      const bytes = existing.reduce((sum, {data}) => sum + data.length * 3 / 4 - (data.match(/=*$/)?.[0].length ?? 0), 0)
      if (files.reduce((sum, file) => sum + file.size, bytes) > MAX_PROMPT_TOTAL_BYTES) {
        throw new Error(`图片合计不能超过 ${MAX_PROMPT_TOTAL_BYTES / 1048576} MB`)
      }
      const images = await Promise.all(files.map(readImage))
      this.update({ images: [...this.value.images, ...images] })
    } catch (error) {
      this.update({ imageError: error instanceof Error ? error.message : '读取图片失败，请重新选择' })
    } finally {
      this.update({ reading: false })
    }
  }
}

async function readImage(file: File): Promise<PromptImage> {
  const src = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = reader.onabort = () => reject(new Error('读取图片失败，请重新选择'))
    reader.readAsDataURL(file)
  })
  return { name: file.name || '粘贴的图片', mediaType: file.type, data: src.slice(src.indexOf(',') + 1) }
}

// One store per signed-in account. Files stay in memory only.
export class PromptDrafts {
  private drafts = new Map<string, PromptDraft>()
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
      const { text, images, reading, sending } = draft.snapshot()
      return Boolean(text || images.length || reading || sending)
    })
    if (pending !== this.reported) {
      this.reported = pending
      this.pendingListener(pending)
    }
  }
  get(hostId?: string, sessionId?: string) {
    const key = JSON.stringify([hostId, sessionId])
    let draft = this.drafts.get(key)
    if (!draft) {
      draft = new PromptDraft()
      this.drafts.set(key, draft)
      draft.subscribe(this.reportPending)
    }
    return draft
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
  prepareHarnessFork(host: RemoteHostInfo, source: string) {
    const scope = draftHostScope(host)
    const value = this.get(scope, source).snapshot()
    if (value.reading || value.sending) throw new Error('还有附件或消息正在处理，请稍后再试。')
    return (destination: string) => {
      if (!destination.trim() || destination === source) throw new Error('主机未返回新的分支，草稿已保留。')
      if (this.pairings.get(host.deviceId) !== scope || this.get(scope, source).snapshot() !== value) {
        throw new Error('分支已创建，但草稿或连接已变化，未移动草稿。')
      }
      const existing = this.get(scope, destination).snapshot()
      if (existing.text || existing.images.length || existing.reading || existing.sending) {
        throw new Error('目标分支已有草稿，已保留两边的内容。')
      }
      this.moveToSession(scope, source, destination)
    }
  }
  moveToSession(hostId: string | undefined, source: string | undefined, destination: string) {
    const draft = this.get(hostId, source)
    this.drafts.set(JSON.stringify([hostId, destination]), draft)
    this.drafts.delete(JSON.stringify([hostId, source]))
    this.reportPending()
  }
}
