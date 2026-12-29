import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { SessionInfo } from '../lib/types.js'
import { IconX } from './icons'
import '../styles/archive-notice.css'

export interface ArchiveChange {
  session: SessionInfo
  archived: boolean
  undo: boolean
  keyboard: boolean
  status: 'pending' | 'success' | 'failure'
  error?: string
}

// Use the same membership change for the live catalog and its inverse in the archive dialog.
export function applyArchiveChange(rows: SessionInfo[], change: ArchiveChange, archiveList = false) {
  const match = (row: SessionInfo) => row.sessionId === change.session.sessionId
  if (change.archived !== archiveList) return rows.filter(row => !match(row))
  return rows.some(match) ? rows : [...rows, change.session]
}

interface Props {
  change: ArchiveChange
  disabled: boolean
  onUndo: () => void
  onDismiss: (change: ArchiveChange) => void
}

export function ArchiveNotice({ change, disabled, onUndo, onDismiss }: Props) {
  const box = useRef<HTMLDivElement>(null)
  const undoButton = useRef<HTMLButtonElement>(null)
  const [paused, setPaused] = useState(false)
  const pending = change.status === 'pending'
  const failed = change.status === 'failure'
  const original = change.archived !== change.undo ? '归档' : '恢复'
  const action = (change.undo ? '撤销' : '') + original
  const message = failed ? action + '失败，' + change.error : pending ? '正在' + action + '…' : '已' + action
  const canUndo = change.undo ? failed : change.status === 'success'

  useLayoutEffect(() => {
    // A keyboard action can remove its own row. Leave focus alone if the user moved on.
    if (change.keyboard && (document.activeElement === document.body || document.activeElement === box.current)) {
      (undoButton.current ?? box.current)?.focus({ preventScroll: true })
    }
  }, [change])
  useEffect(() => {
    if (paused || disabled || change.status !== 'success') return
    const timer = window.setTimeout(() => onDismiss(change), 10000)
    return () => window.clearTimeout(timer)
  }, [change, disabled, paused, onDismiss])

  return <div ref={box} className="archive-notice" data-testid="archive-notice" data-pending={pending}
    data-state={change.status} tabIndex={-1}
    onMouseEnter={() => setPaused(true)} onMouseLeave={() => setPaused(!!box.current?.matches(':focus-within'))}
    onFocus={() => setPaused(true)} onBlur={() => setPaused(!!box.current?.matches(':hover'))}>
    <span role={failed ? 'alert' : 'status'} aria-atomic="true">
      {message}<span className="archive-notice-title">{change.session.title}</span>
    </span>
    {canUndo && <button ref={undoButton} type="button" data-testid="archive-undo" disabled={disabled}
      aria-label={(failed ? '重试' : '') + '撤销' + original} onClick={onUndo}>{failed ? '重试撤销' : '撤销'}</button>}
    {!pending && <button type="button" aria-label="关闭提示" onClick={() => onDismiss(change)}><IconX size={15} /></button>}
  </div>
}
