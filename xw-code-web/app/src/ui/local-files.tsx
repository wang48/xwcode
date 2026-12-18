import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { ChatMessage } from '../lib/types.js'
import { useFileContext, useFilePreview } from './file-context'
import {
  bodyOutsideMarkdownLinks,
  extractImagePathsFromBody,
  extractImagePathsFromMessage,
  fileName,
  isExternalUrl,
  isImagePath,
  readFileWithCandidates,
} from './file-client'
import { imageThumbnail } from './image-thumbnail'
import { IconFileText, IconImage } from './icons'
import { useMediaQuery } from './useMediaQuery'

interface LocalImageProps {
  path: string
  alt?: string
  variant?: 'inline' | 'thumb' | 'body'
  preferredPaths?: string[]
}

type ImageState =
  | { status: 'loading' }
  | { status: 'ready'; url: string; external: true }
  | { status: 'ready'; url: string; external: false; resolvedPath: string }
  | { status: 'error'; message: string }

const IMAGE_TIMEOUT_MS = 15_000

/** Inline image rendered from the Host file reader as a Blob URL. */
export function LocalImage({ path, alt, variant = 'inline', preferredPaths }: LocalImageProps) {
  const fileContext = useFileContext()
  const { openPreview } = useFilePreview()
  const [state, setState] = useState<ImageState>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const placeholder = useRef<HTMLSpanElement>(null)
  const [nearViewport, setNearViewport] = useState(false)
  const preferredKey = preferredPaths?.join('|') ?? ''

  useEffect(() => {
    if (!placeholder.current) return
    if (typeof IntersectionObserver === 'undefined') {
      setNearViewport(true)
      return
    }
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        observer.disconnect()
        setNearViewport(true)
      }
    }, { rootMargin: '200px' })
    observer.observe(placeholder.current)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    if (!nearViewport) return
    const { client, sessionId, workspacePath, cwd } = fileContext
    if (isExternalUrl(path)) {
      setState({ status: 'ready', url: path, external: true })
      return undefined
    }

    if (client === undefined || sessionId === undefined) {
      setState({ status: 'error', message: '当前没有可用的 Host 连接' })
      return undefined
    }

    const controller = new AbortController()
    const { signal } = controller
    let objectUrl: string | undefined
    setState({ status: 'loading' })
    const timeout = window.setTimeout(() => {
      controller.abort()
      setState({ status: 'error', message: '图片加载超时' })
    }, IMAGE_TIMEOUT_MS)
    const run = async (): Promise<void> => {
      try {
        const { file, path: resolvedPath } = await readFileWithCandidates(client, sessionId, path, {
          workspacePath,
          cwd,
          preferredPaths,
          cacheScope: fileContext,
        }, { signal })
        if (signal.aborted) return
        const preview = /^image\/(png|jpeg)$/.test(file.content.type)
          ? await imageThumbnail(file.content, variant === 'thumb' ? 384 : variant === 'body' ? 768 : 1536, () => signal.aborted)
              .catch(() => undefined)
          : undefined
        if (signal.aborted) return
        objectUrl = URL.createObjectURL(preview ?? file.content)
        setState({ status: 'ready', url: objectUrl, external: false, resolvedPath })
      } catch (error) {
        if (!signal.aborted) setState({ status: 'error', message: error instanceof Error ? error.message : '无法加载图片' })
      } finally {
        window.clearTimeout(timeout)
      }
    }
    void run()
    return () => {
      controller.abort()
      window.clearTimeout(timeout)
      if (objectUrl !== undefined) URL.revokeObjectURL(objectUrl)
    }
  }, [attempt, fileContext, nearViewport, path, preferredKey, variant])

  const variantClass = variant === 'inline' ? '' : ` local-image-${variant}`

  if (state.status === 'loading') {
    return (
      <span ref={placeholder} className={`local-image local-image-loading${variantClass}`} data-testid="local-image-loading">
        <span className="spinner" aria-hidden="true" />
      </span>
    )
  }

  if (state.status === 'error') {
    return (
      <span
        className={`local-image-error${variantClass}`}
        data-testid="local-image-error"
        data-path={path}
        title={`${state.message} · ${path}`}
      >
        <IconFileText size={14} />
        <span className="local-image-error-text">图片加载失败 · {fileName(path)}</span>
        <button
          type="button"
          className="local-image-retry"
          data-testid="local-image-retry"
          onClick={() => setAttempt(value => value + 1)}
        >
          重试
        </button>
      </span>
    )
  }

  if (state.external) {
    return <img className={`local-image-external${variantClass}`} src={state.url} alt={alt ?? fileName(path)} />
  }

  return (
    <button
      type="button"
      className={`local-image local-image-ready${variantClass}`}
      data-testid="local-image"
      data-path={path}
      title={`预览图片 · ${state.resolvedPath}`}
      onClick={() => openPreview(state.resolvedPath)}
    >
      <img src={state.url} alt={alt ?? fileName(path)} loading="lazy" />
    </button>
  )
}

export function FileRef({ path, label }: { path: string; label?: ReactNode }) {
  const { openPreview } = useFilePreview()
  const image = isImagePath(path)
  const FileIcon = image ? IconImage : IconFileText
  return (
    <button
      type="button"
      className="file-ref"
      data-image={image || undefined}
      data-testid="file-ref"
      data-path={path}
      title={path}
      onClick={() => openPreview(path)}
    >
      <FileIcon size={13} />
      <span className="file-ref-name">{label ?? fileName(path)}</span>
    </button>
  )
}

/** Body image references (plain text / inline code) rendered as blob cards. */
export function MessageImageGallery({ text, streaming = false }: { text: string; streaming?: boolean }) {
  const paths = useMemo(() => streaming ? [] : extractImagePathsFromBody(text), [text, streaming])
  if (streaming || !paths.length) return null
  return <BodyImageGallery text={text} paths={paths} />
}

function BodyImageGallery({ text, paths }: { text: string; paths: string[] }) {
  const wide = useMediaQuery('(min-width: 720px)')
  const items = useMemo(() => {
    const bodyPaths = wide ? extractImagePathsFromBody(bodyOutsideMarkdownLinks(text)) : paths
    const directories = [
      ...new Set(
        bodyPaths
          .filter(path => path.includes('/') && !/^[A-Za-z]:\//.test(path))
          .map(path => path.slice(0, path.lastIndexOf('/'))),
      ),
    ]
    return bodyPaths.map(path => ({
      path,
      preferredPaths:
        path.includes('/') || directories.length === 0
          ? undefined
          : directories.map(directory => `${directory}/${path}`),
    }))
  }, [paths, text, wide])
  if (!items.length) return null
  return (
    <div className="message-image-gallery" data-testid="message-image-gallery">
      {items.map(item => (
        <LocalImage
          key={item.path}
          path={item.path}
          alt={fileName(item.path)}
          variant="body"
          preferredPaths={item.preferredPaths}
        />
      ))}
    </div>
  )
}

/** Thumbnail grid for images mentioned by a tool call. */
export function ImageGallery({ message }: { message: Pick<ChatMessage, 'toolInput' | 'toolOutput' | 'toolCard' | 'toolDetail' | 'text'> }) {
  const paths = extractImagePathsFromMessage(message).filter(path => isImagePath(path))
  if (paths.length === 0) return null
  return (
    <div className="image-gallery" data-testid="image-gallery">
      {paths.map(path => (
        <LocalImage key={path} path={path} variant="thumb" alt={fileName(path)} />
      ))}
    </div>
  )
}
