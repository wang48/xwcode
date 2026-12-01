import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { SessionInfo } from '../lib/types.js'
import { formatRelativeTime } from './format'
import { IconArchive, IconFolder, IconFolderOpen, IconMonitor, IconPin, IconRestore } from './icons'
import type { SessionGroup } from './session-groups.js'
import type { LiveSessionStatus } from './SessionList'

const statusText = {
  idle: '空闲',
  running: '运行中',
  waitingApproval: '等待批准',
  waitingInput: '等待输入',
}
const updatedFormat = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' })

export function WideProjectRow({ group, open, showHost, onToggle }: {
  group: SessionGroup
  open: boolean
  showHost: boolean
  onToggle: () => void
}) {
  const Folder = open ? IconFolderOpen : IconFolder
  return <button type="button" className="session-group-head wide-project" data-testid="workspace-item"
    data-workspace-id={group.workspaceId} data-host-id={group.hostId} aria-expanded={open}
    title={group.workspacePath || group.workspaceTitle} onClick={onToggle}>
    <Folder size={16} />
    <span className="session-group-title">{group.workspaceTitle}</span>
    {showHost && <span className="session-group-host">{group.hostName}</span>}
    <span className="ws-count" aria-label={`${group.sessions.length} 个会话`}>{group.sessions.length}</span>
  </button>
}

interface WideSessionRowProps {
  group: SessionGroup
  session: SessionInfo
  selected: boolean
  state: LiveSessionStatus['state']
  pinned: boolean
  archived?: boolean
  disabled?: boolean
  now?: number
  onSelect: () => void
  onTogglePin?: () => void
  onToggleArchive?: () => void
}

export function WideSessionRow({
  group, session, selected, state, pinned, archived, disabled, now, onSelect, onTogglePin, onToggleArchive,
}: WideSessionRowProps) {
  const [open, setOpen] = useState(false)
  const row = useRef<HTMLDivElement>(null)
  const preview = useRef<HTMLDivElement>(null)
  const timer = useRef<number>(undefined)
  const longPressed = useRef(false)
  const previewId = useId()
  const openSoon = () => {
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setOpen(true), 400)
  }
  const dismiss = () => {
    window.clearTimeout(timer.current)
    setOpen(false)
  }
  const closeSoon = () => {
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setOpen(false), 120)
  }
  useEffect(() => () => window.clearTimeout(timer.current), [])
  useLayoutEffect(() => {
    const anchor = row.current
    const panel = preview.current
    if (!open || !anchor || !panel) return
    const gap = 8
    const position = () => {
      const rect = anchor.getBoundingClientRect()
      const { clientWidth, clientHeight } = document.documentElement
      const { width, height } = panel.getBoundingClientRect()
      const fitsRight = rect.right + width + 2 * gap <= clientWidth
      const fitsLeft = rect.left >= width + 2 * gap
      const left = fitsRight ? rect.right + gap : fitsLeft ? rect.left - width - gap : rect.left
      const top = fitsRight || fitsLeft ? rect.top : rect.bottom + height + 2 * gap <= clientHeight
        ? rect.bottom + gap : rect.top - height - gap
      panel.style.left = Math.max(gap, Math.min(left, clientWidth - width - gap)) + 'px'
      panel.style.top = Math.max(gap, Math.min(top, clientHeight - height - gap)) + 'px'
    }
    const closeOnScroll = (event: Event) => {
      if (event.target instanceof Node && !panel.contains(event.target)) dismiss()
    }
    const closeOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !anchor.contains(event.target) && !panel.contains(event.target)) dismiss()
    }
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') dismiss() }
    position()
    const observer = new ResizeObserver(position)
    observer.observe(panel)
    window.addEventListener('resize', position)
    document.addEventListener('scroll', closeOnScroll, true)
    document.addEventListener('pointerdown', closeOutside)
    document.addEventListener('keydown', escape)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', position)
      document.removeEventListener('scroll', closeOnScroll, true)
      document.removeEventListener('pointerdown', closeOutside)
      document.removeEventListener('keydown', escape)
    }
  }, [open])
  const pinLabel = (pinned ? '取消置顶' : '置顶') + (group.backend === 'harness' ? '' : '（此设备）')
  const archiveLabel = (archived ? '恢复会话' : '归档会话')
    + (group.backend === 'harness' || group.backend === 'codex' ? '' : '（此设备）')
  const updatedAt = session.updatedAt
  const date = open && updatedAt !== undefined ? new Date(updatedAt) : null
  const updated = date && Number.isFinite(date.getTime()) ? date : null
  const title = session.title || '未命名会话'

  return <div ref={row} className="wide-session" data-selected={selected} data-state={state}>
    <button type="button" className={selected ? 'session-row selected' : 'session-row'}
      data-testid="session-item" data-session-id={session.sessionId} data-host-id={group.hostId}
      data-backend={group.backend} data-running={state !== 'idle'} aria-current={selected || undefined}
      aria-describedby={open ? previewId : undefined}
      onPointerEnter={event => { if (event.pointerType === 'mouse' || event.pointerType === 'pen') openSoon() }}
      onPointerLeave={event => { if (event.pointerType !== 'touch') closeSoon() }}
      onPointerDown={event => {
        longPressed.current = false
        if (event.pointerType !== 'touch') return
        window.clearTimeout(timer.current)
        timer.current = window.setTimeout(() => { longPressed.current = true; setOpen(true) }, 500)
      }}
      onPointerUp={event => { if (event.pointerType === 'touch') window.clearTimeout(timer.current) }}
      onPointerCancel={dismiss}
      onFocus={event => { if (event.currentTarget.matches(':focus-visible')) { window.clearTimeout(timer.current); setOpen(true) } }}
      onBlur={dismiss} onClick={() => {
        if (longPressed.current) { longPressed.current = false; return }
        dismiss()
        onSelect()
      }}>
      <span className="session-row-title">{title}</span>
      {state !== 'idle' && <span className="wide-session-state"><span className="sr-only">{statusText[state]}</span></span>}
    </button>
    {(onTogglePin || onToggleArchive) && <div className="wide-session-actions" onPointerEnter={dismiss}>
      {onTogglePin && <button type="button" className="wide-session-action wide-session-pin"
        data-testid="session-pin" title={pinLabel} aria-label={pinLabel} aria-pressed={pinned}
        disabled={disabled} onClick={() => { dismiss(); onTogglePin() }}><IconPin size={15} /></button>}
      {onToggleArchive && <button type="button" className="wide-session-action"
        data-testid="session-archive" title={archiveLabel} aria-label={archiveLabel} disabled={disabled}
        onClick={() => { dismiss(); onToggleArchive() }}>
        {archived ? <IconRestore size={15} /> : <IconArchive size={15} />}
      </button>}
    </div>}
    {open && createPortal(<div ref={preview} id={previewId} role="tooltip" data-testid="session-preview"
      className="wide-session-preview" onPointerEnter={() => window.clearTimeout(timer.current)} onPointerLeave={closeSoon}>
      <div className="wide-preview-head">
        <strong title={title}>{title}</strong>
        {updated && <time dateTime={updated.toISOString()} title={updatedFormat.format(updated)}>
          <IconMonitor size={13} /><span aria-hidden="true">{formatRelativeTime(updatedAt, now)}</span>
          <span className="sr-only">更新时间 {updatedFormat.format(updated)}</span>
        </time>}
      </div>
      <div className="wide-preview-project">
        <IconFolder size={14} /><span title={group.workspacePath || group.workspaceTitle}>
          <span className="sr-only">项目 </span>{group.workspaceTitle}
        </span>
        {state !== 'idle' && <small>{statusText[state]}</small>}
      </div>
    </div>, document.body)}
  </div>
}
