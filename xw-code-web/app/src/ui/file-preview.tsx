import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { FilePreviewContext, useFileContext, useFilePreview } from './file-context'
import {
  decodeChunk,
  fileName,
  isImagePath,
  readFileWithCandidates,
} from './file-client'
import type { PromptImage } from '../lib/types'
import { imageThumbnail } from './image-thumbnail'
import { IconFileText, IconX } from './icons'
import { ExternalImage } from './ExternalImage'

const TEXT_PREVIEW_LIMIT = 200 * 1024

interface PreviewState {
  status: 'loading' | 'ready' | 'error'
  imageUrl?: string
  text?: string
  error?: string
  truncated?: boolean
  bytes?: number
}

export function FilePreviewProvider({ children }: { children: ReactNode }) {
  const scope = useFileContext()
  const [preview, setPreview] = useState<{ scope: typeof scope; path: string; imageUrl?: string }>()
  const value = useMemo(
    () => ({ openPreview: (path: string, imageUrl?: string) => setPreview({ scope, path, imageUrl }) }),
    [scope],
  )
  // A preview must never read its old path through the new conversation.
  if (preview && preview.scope !== scope) setPreview(undefined)
  return (
    <FilePreviewContext.Provider value={value}>
      {children}
      {preview?.scope === scope ? (
        <FilePreviewModal {...preview} onClose={() => setPreview(undefined)} />
      ) : null}
    </FilePreviewContext.Provider>
  )
}

export function AttachmentPreview({ name, src, testId, original }: {
  name: string; src: string; testId?: string; original?: PromptImage
}) {
  const { openPreview } = useFilePreview()
  const button = useRef<HTMLButtonElement>(null)
  const [preview, setPreview] = useState<{ source: string; url: string }>()
  // Composer images already have a thumbnail. For history, defer even the
  // base64 decoding until this row is close to the viewport.
  const thumbnail = !original && src.length > 8192 && /^data:image\/(?:png|jpeg);base64,/i.test(src)
  useEffect(() => {
    if (!thumbnail || !button.current) return
    let cancelled = false
    let url: string | undefined
    const prepare = async () => {
      const blob = await imageThumbnail(() => {
        const comma = src.indexOf(',')
        return new Blob([decodeChunk(src.slice(comma + 1))], { type: src.slice(5, src.indexOf(';')) })
      }, 512, () => cancelled).catch(() => undefined)
      if (cancelled) return
      if (blob) url = URL.createObjectURL(blob)
      setPreview({ source: src, url: url ?? src })
    }
    const observer = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return
      observer?.disconnect()
      void prepare()
    }, { rootMargin: '200px' })
    if (observer) observer.observe(button.current)
    else void prepare()
    return () => {
      cancelled = true
      observer?.disconnect()
      if (url) URL.revokeObjectURL(url)
    }
  }, [src, thumbnail])

  if (!/^data:image\/(?:png|jpeg|webp|gif);base64,/i.test(src)) {
    return <ExternalImage key={src} src={src} alt={name} />
  }
  const visible = !thumbnail ? src : preview?.source === src ? preview.url : undefined
  return <button ref={button} type="button" className="attachment-preview" aria-label={`预览图片：${name}`}
    onClick={() => openPreview(name, original ? `data:${original.mediaType};base64,${original.data}` : src)}>
    {visible ? <img data-testid={testId} src={visible} alt={name} loading="lazy" /> : name}
  </button>
}

export function FilePreviewModal({ path, imageUrl, onClose }: { path: string; imageUrl?: string; onClose: () => void }) {
  const fileContext = useFileContext()
  const [state, setState] = useState<PreviewState>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const dialog = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    if (imageUrl !== undefined) {
      setState({ status: 'ready', imageUrl })
      return
    }
    const { client, sessionId, workspacePath, cwd } = fileContext
    const controller = new AbortController()
    const { signal } = controller
    let objectUrl: string | undefined
    setState({ status: 'loading' })
    const run = async (): Promise<void> => {
      if (client === undefined || sessionId === undefined) {
        setState({ status: 'error', error: '当前没有可用的 Host 连接' })
        return
      }
      try {
        const image = isImagePath(path)
        const { file } = await readFileWithCandidates(
          client,
          sessionId,
          path,
          { workspacePath, cwd, cacheScope: fileContext },
          image ? { signal } : { signal, offset: 0, length: TEXT_PREVIEW_LIMIT },
        )
        if (signal.aborted) return
        if (image) {
          objectUrl = URL.createObjectURL(file.content)
          setState({ status: 'ready', imageUrl: objectUrl, bytes: file.bytes })
          return
        }
        const text = await file.content.text()
        if (!signal.aborted) {
          setState({
            status: 'ready',
            text,
            truncated: (file.bytes ?? 0) > TEXT_PREVIEW_LIMIT,
            bytes: file.bytes,
          })
        }
      } catch (cause) {
        if (!signal.aborted) {
          setState({
            status: 'error',
            error: cause instanceof Error ? cause.message : '无法读取文件',
          })
        }
      }
    }
    void run()
    return () => {
      controller.abort()
      if (objectUrl !== undefined) URL.revokeObjectURL(objectUrl)
    }
  }, [fileContext, path, imageUrl, attempt])

  useEffect(() => {
    const element = dialog.current
    const previousFocus = document.activeElement
    element?.showModal()
    return () => {
      element?.close()
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus({ preventScroll: true })
    }
  }, [])

  return (
    <dialog
      ref={dialog}
      className="file-preview-overlay"
      data-testid="file-preview"
      aria-label={`文件预览：${fileName(path)}`}
      onCancel={event => { event.preventDefault(); onClose() }}
      onMouseDown={event => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div className="file-preview-panel">
        <header className="file-preview-head">
          <span className="file-preview-icon">
            <IconFileText size={15} />
          </span>
          <span className="file-preview-title" title={path}>
            {fileName(path)}
          </span>
          <button
            type="button"
            className="icon-btn file-preview-close"
            data-testid="file-preview-close"
            title="关闭预览"
            aria-label="关闭预览"
            onClick={onClose}
          >
            <IconX size={16} />
          </button>
        </header>

        <div className="file-preview-body">
          {state.status === 'loading' ? (
            <div className="file-preview-loading" role="status">
              <span className="spinner" aria-hidden="true" />
              正在读取…
            </div>
          ) : state.status === 'error' ? (
            <div className="file-preview-error" data-testid="file-preview-error" role="alert">
              <IconFileText size={20} />
              <strong>无法读取文件</strong>
              <span>{state.error ?? '未知错误'}</span>
              {imageUrl === undefined && <button type="button" className="btn-ghost" data-testid="file-preview-retry"
                onClick={() => setAttempt(value => value + 1)}>重试读取</button>}
            </div>
          ) : state.imageUrl !== undefined ? (
            <img className="file-preview-image" src={state.imageUrl} alt={fileName(path)}
              onError={() => setState({ status: 'error', error: '图片无法打开，请重新读取或选择其他图片。' })} />
          ) : (
            <>
              <pre className="file-preview-text" data-testid="file-preview-text">
                {state.text}
              </pre>
              {state.truncated === true ? (
                <div className="file-preview-truncated">文件超过 200KB，仅显示前 200KB</div>
              ) : null}
            </>
          )}
        </div>

        {(path !== fileName(path) || state.bytes !== undefined) && <footer className="file-preview-foot">
          <span title={path}>{path}</span>
          {state.bytes !== undefined && <span>{state.bytes.toLocaleString()} 字节</span>}
        </footer>}
      </div>
    </dialog>
  )
}
