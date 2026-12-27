import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { SessionInfo } from '../lib/types.js'
import { IconArrowDown, IconPanelLeft } from './icons'

const menus = { file: '文件', edit: '编辑', view: '视图', help: '帮助' } as const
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
  return (
    <div className="desktop-menu-bar" data-platform={window.desktopChrome?.platform} role="toolbar" aria-label="应用菜单与导航">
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
