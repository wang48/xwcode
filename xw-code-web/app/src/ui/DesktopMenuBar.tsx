import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { SessionInfo } from '../lib/types.js'
import { IconArrowDown, IconPanelLeft } from './icons'

// Keep the IPC command "file" compatible with older Windows preloads.
const menus = { file: '应用', edit: '编辑', view: '视图', connections: '连接', help: '帮助' } as const
type MenuName = keyof typeof menus
type Page = { section: string | null; sessionId?: string }

interface Props {
  section: string | null
  sessionId?: string
  sessions: SessionInfo[]
  sidebarExpanded: boolean
  toggleSidebar(): void
  showSession(id?: string): void
  onError(error: unknown): void
}

function samePage(a: Page, b: Page) {
  return a.section === b.section && a.sessionId === b.sessionId
}

export function DesktopMenuBar({ section, sessionId, sessions, sidebarExpanded, toggleSidebar, showSession, onError }: Props) {
  const chat = section === null ? sessionId : undefined
  const page = useMemo(() => ({ section, sessionId: chat }), [section, chat])
  const [history, setHistory] = useState<{ pages: Page[]; index: number }>(() => ({ pages: [page], index: 0 }))
  const movingTo = useRef<number | null>(null)

  // Record actual visits, including category changes made in the native settings view.
  useLayoutEffect(() => {
    const index = movingTo.current
    movingTo.current = null
    setHistory(previous => {
      if (index !== null && samePage(previous.pages[index], page)) return { ...previous, index }
      if (samePage(previous.pages[previous.index], page)) return previous
      // Inline Back and Escape reuse the parent visit, keeping Forward available.
      const current = previous.pages[previous.index].section
      const parent = current === 'clients' ? 'network' : current === 'overview' ? 'tools' : current === 'invite-setup' ? 'invite' :
        current && (['endpoints', 'hosts-setup', 'hosts-join', 'add-computer', 'use-computer', 'invite'].includes(current) || current.startsWith('hosts/')) ? 'hosts' : undefined
      if (parent && page.section === parent && previous.pages[previous.index - 1]?.section === parent) {
        return { ...previous, index: previous.index - 1 }
      }
      const pages = previous.pages.slice(0, previous.index + 1)
      // A direct visit from the workspace needs the same parent as the inline Back button.
      if (current === null && page.section && (page.section.startsWith('hosts/') ||
          ['hosts-join', 'add-computer', 'use-computer'].includes(page.section))) pages.push({ section: 'hosts' })
      pages.push(page)
      return { pages, index: pages.length - 1 }
    })
  }, [page])

  function reachable(direction: -1 | 1) {
    for (let i = history.index + direction; i >= 0 && i < history.pages.length; i += direction) {
      const candidate = history.pages[i]
      if (samePage(candidate, page)) continue
      const id = candidate.sessionId
      if (!id || sessions.some(item => item.sessionId === id)) return i
    }
    return null
  }

  async function move(index: number | null) {
    if (index === null || movingTo.current !== null) return
    movingTo.current = index
    const next = history.pages[index]
    try {
      if (next.section !== null) {
        await window.desktopSettings!.open(next.section)
      } else {
        showSession(next.sessionId)
        if (section !== null) await window.desktopSettings!.close()
      }
    } catch (error) {
      movingTo.current = null
      onError(error)
    }
  }

  const back = reachable(-1)
  const forward = reachable(1)
  const toggleLabel = sidebarExpanded ? '收起会话列表' : '展开会话列表'
  const openMenu = window.desktopChrome?.openMenu
  const toolbar = useRef<HTMLDivElement>(null)
  const previousFocus = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    if (!openMenu) return
    const activate = (event: KeyboardEvent) => {
      if (event.key !== 'F10' || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey ||
          event.defaultPrevented || document.querySelector('dialog[open]')) return
      event.preventDefault()
      // Electron can omit relatedTarget when focus crosses a native view.
      const origin = document.activeElement
      if (origin instanceof HTMLElement && !toolbar.current?.contains(origin)) previousFocus.current = origin
      toolbar.current?.querySelector<HTMLButtonElement>('[aria-haspopup]')?.focus()
    }
    document.addEventListener('keydown', activate)
    return () => document.removeEventListener('keydown', activate)
  }, [openMenu])
  return (
    <div className="desktop-menu-bar" ref={toolbar} data-platform={window.desktopChrome?.platform} role="toolbar"
      aria-label="应用菜单与导航" aria-keyshortcuts={openMenu ? 'F10' : undefined}
      onFocus={event => {
        if (event.relatedTarget instanceof HTMLElement && !event.currentTarget.contains(event.relatedTarget)) {
          previousFocus.current = event.relatedTarget
        }
      }}
      onKeyDown={event => {
        if (event.key === 'Escape' && previousFocus.current?.isConnected) {
          event.preventDefault()
          previousFocus.current.focus()
          return
        }
        const controls = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled')]
        const position = controls.indexOf(event.target as HTMLButtonElement)
        if (position < 0 || event.altKey || event.metaKey || event.ctrlKey) return
        if (event.key === 'ArrowDown' && controls[position].hasAttribute('aria-haspopup')) {
          event.preventDefault()
          controls[position].click()
          return
        }
        const index = event.key === 'Home' ? 0 : event.key === 'End' ? controls.length - 1 :
          event.key === 'ArrowLeft' ? position - 1 : event.key === 'ArrowRight' ? position + 1 : undefined
        if (index === undefined) return
        event.preventDefault()
        controls[(index + controls.length) % controls.length].focus()
      }}>
      <button type="button" data-testid="sidebar-toggle" title={toggleLabel} aria-label={toggleLabel} aria-controls="workspace-sidebar"
        aria-expanded={sidebarExpanded} onClick={toggleSidebar}><IconPanelLeft size={17}/></button>
      <button type="button" data-testid="desktop-back" title="后退" aria-label="后退" disabled={back === null}
        onClick={() => void move(back)}><IconArrowDown size={16} className="desktop-arrow-back"/></button>
      <button type="button" data-testid="desktop-forward" title="前进" aria-label="前进" disabled={forward === null}
        onClick={() => void move(forward)}><IconArrowDown size={16} className="desktop-arrow-forward"/></button>
      {openMenu && (Object.keys(menus) as MenuName[]).map(name => (
        <button type="button" key={name} data-testid={`desktop-menu-${name}`} aria-haspopup="menu"
          onMouseDown={event => event.preventDefault()}
          onClick={event => {
            const bounds = event.currentTarget.getBoundingClientRect()
            void openMenu(name, Math.round(bounds.left), Math.round(bounds.bottom)).catch(onError)
          }}>{menus[name]}</button>
      ))}
    </div>
  )
}
