import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { copyText } from './clipboard'
import { IconChevronRight, IconClipboard, IconCompose, IconFolder, IconFolderOpen, IconMore, IconPin } from './icons'
import type { ProjectActions } from './SessionList'
import type { SessionGroup } from './session-groups'
import { SessionIndicator } from './SessionIndicator'
import { useToolPopup } from './useToolPopup'
import { SessionMatch } from './SessionMatch'

interface ProjectRowProps {
  query: string
  group: SessionGroup
  open: boolean
  unread: boolean
  wide: boolean
  showHost: boolean
  onToggle: () => void
  actions: ProjectActions
}

export function ProjectRow({ group, query, open, unread, wide, showHost, onToggle, actions }: ProjectRowProps) {
  const [menuOpen, setMenuOpen] = useState(false)
  const [feedback, setFeedback] = useState('')
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const menuId = useId()
  const pinned = actions.isPinned(group)
  const disabledReason = actions.createDisabledReason(group)
  const Folder = wide && open ? IconFolderOpen : IconFolder
  const createLabel = '在「' + group.workspaceTitle + '」中新建对话'
  const realProject = group.workspaceId !== '__orphan'
  const atLimit = group.sessionListLimit !== undefined && group.sessions.length >= group.sessionListLimit
  const limitHint = group.sessionListLimit ? `主机每个项目最多返回 ${group.sessionListLimit} 条会话` : undefined

  useToolPopup(menuOpen, setMenuOpen, 'trigger', trigger, panel)
  useEffect(() => {
    if (!feedback) return
    const timeout = window.setTimeout(() => setFeedback(''), 2300)
    return () => window.clearTimeout(timeout)
  }, [feedback])
  function closeMenu() {
    setMenuOpen(false)
    trigger.current?.focus({preventScroll: true})
  }
  return <div className="project-row" data-menu-open={menuOpen}>
    <button type="button" className={wide ? 'session-group-head wide-project' : 'session-group-head'}
      data-testid="workspace-item" data-workspace-id={group.workspaceId} data-host-id={group.hostId}
      aria-expanded={open} title={group.workspacePath || group.workspaceTitle} onClick={onToggle}>
      {!wide && <IconChevronRight className="chev" size={13} />}
      <Folder size={wide ? 16 : 14} />
      <span className="session-group-title"><SessionMatch text={group.workspaceTitle} query={query} /></span>
      {unread && <SessionIndicator state="unread" />}
      {pinned && <span className="project-pin-indicator" role="img" aria-label="已置顶"><IconPin size={12} /></span>}
      {showHost && <span className="session-group-host" title={group.hostName}>{group.hostName}</span>}
      <span className="ws-count" title={limitHint}
        aria-label={group.sessions.length + ' 个会话' + (limitHint ? '，' + limitHint : '')}>
        {group.sessions.length}{atLimit && '+'}
      </span>
    </button>
    {realProject && <div className="project-row-actions">
      <button type="button" className="project-action" data-testid="project-menu" ref={trigger}
        title="项目选项" aria-label={group.workspaceTitle + '的项目选项'} aria-haspopup="menu"
        aria-expanded={menuOpen} aria-controls={menuOpen ? menuId : undefined} onClick={() => setMenuOpen(!menuOpen)}>
        <IconMore size={16} />
      </button>
      <button type="button" className="project-action" data-testid="project-create" title={disabledReason || createLabel}
        aria-label={createLabel} aria-description={disabledReason} disabled={!!disabledReason} onClick={() => actions.create(group)}>
        <IconCompose size={16} />
      </button>
    </div>}
    {feedback && <span role="status" className="project-feedback">{feedback}</span>}
    {menuOpen && createPortal(<div ref={panel} className="menu-panel project-menu" role="menu"
      id={menuId} aria-label="项目选项" onKeyDown={event => {
        if (event.key === 'Escape') {
          event.stopPropagation()
          event.preventDefault()
          closeMenu()
        } else if (event.key === 'Tab') {
          closeMenu()
        } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
          event.preventDefault()
          const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
          const index = items.indexOf(document.activeElement as HTMLButtonElement)
          const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 :
            (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
          items[next]?.focus()
        }
      }}>
      <button type="button" className="menu-item" role="menuitem" onClick={() => {
        closeMenu()
        actions.togglePin(group)
      }}><IconPin size={16} />{pinned ? '取消置顶项目' : '置顶项目'}</button>
      {group.workspacePath && <button type="button" className="menu-item" role="menuitem" onClick={async () => {
        closeMenu()
        const copied = await copyText(group.workspacePath)
        setFeedback(copied ? '已复制项目目录' : '未能复制项目目录')
      }}><IconClipboard size={16} />复制项目目录</button>}
    </div>, document.body)}
  </div>
}
