import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { FilePreviewContext, useFileContext, useFilePreview } from './file-context'
import {
  blobUrlFromBase64,
  decodeBase64Text,
  fileName,
  isImagePath,
  mimeForPath,
  readFileWithCandidates,
} from './file-client'
import { IconFileText, IconX } from './icons'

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
  const [preview, setPreview] = useState<{ path: string; imageUrl?: string }>()
  const value = useMemo(
    () => ({ openPreview: (path: string, imageUrl?: string) => setPreview({ path, imageUrl }) }),
    [],
  )
  return (
    <FilePreviewContext.Provider value={value}>
      {children}
      {preview ? (
        <FilePreviewModal {...preview} onClose={() => setPreview(undefined)} />
      ) : null}
    </FilePreviewContext.Provider>
  )
}

export function AttachmentPreview({ name, src, testId }: { name: string; src: string; testId?: string }) {
  const { openPreview } = useFilePreview()
  return <button type="button" className="attachment-preview" aria-label={`预览图片：${name}`}
    onClick={() => openPreview(name, src)}>
    <img data-testid={testId} src={src} alt={name} loading="lazy" />
  </button>
}

export function FilePreviewModal({ path, imageUrl, onClose }: { path: string; imageUrl?: string; onClose: () => void }) {
  const { client, sessionId, workspacePath, cwd } = useFileContext()
  const [state, setState] = useState<PreviewState>({ status: 'loading' })
  const dialog = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    if (imageUrl !== undefined) {
      setState({ status: 'ready', imageUrl })
      return
    }
    let cancelled = false
    let objectUrl: string | undefined
    setState({ status: 'loading' })
    const run = async (): Promise<void> => {
      if (client === undefined || sessionId === undefined) {
        setState({ status: 'error', error: '当前没有可用的 Host 连接' })
        return
      }
      try {
        if (isImagePath(path)) {
          const { file } = await readFileWithCandidates(client, sessionId, path, {
            workspacePath,
            cwd,
          })
          if (cancelled) return
          const mime = mimeForPath(file.absolutePath ?? path)
          const url = blobUrlFromBase64(file.data, mime)
          if (url === undefined) throw new Error('图片数据无法解析')
          objectUrl = url
          setState({ status: 'ready', imageUrl: url, bytes: file.bytes })
          return
        }
        const { file } = await readFileWithCandidates(
          client,
          sessionId,
          path,
          { workspacePath, cwd },
          { offset: 0, length: TEXT_PREVIEW_LIMIT },
        )
        if (!cancelled) {
          setState({
            status: 'ready',
            text: decodeBase64Text(file.data),
            truncated: (file.bytes ?? 0) > TEXT_PREVIEW_LIMIT,
            bytes: file.bytes,
          })
        }
      } catch (cause) {
        if (!cancelled) {
          setState({
            status: 'error',
            error: cause instanceof Error ? cause.message : '无法读取文件',
          })
        }
      }
    }
    void run()
    return () => {
      cancelled = true
      if (objectUrl !== undefined) URL.revokeObjectURL(objectUrl)
    }
  }, [client, cwd, path, imageUrl, sessionId, workspacePath])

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
            <div className="file-preview-error" data-testid="file-preview-error">
              <IconFileText size={20} />
              <strong>无法读取文件</strong>
              <span>{state.error ?? '未知错误'}</span>
            </div>
          ) : state.imageUrl !== undefined ? (
            <img className="file-preview-image" src={state.imageUrl} alt={fileName(path)} />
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
