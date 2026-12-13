import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { SessionInfo } from '../lib/types.js'
import { IconArrowDown, IconDownload, IconInfo, IconPanelLeft, IconRefresh } from './icons'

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

function DesktopUpdateButton({ onError }: Pick<Props, 'onError'>) {
  const [state, setState] = useState<DesktopUpdateState>({ phase: 'idle' })
  const [confirming, setConfirming] = useState<DesktopUpdateState['phase']>()
  useEffect(() => window.desktopChrome?.onUpdate?.(setState), [])

  const { phase, latestVersion, percent } = state
  if (phase === 'idle') return null
  const action = phase === 'available' || phase === 'ready'
  const label = {
    available: '下载更新',
    downloading: percent == null ? '下载中' : `下载中 ${percent}%`,
    ready: '重启并更新',
    installing: '正在更新',
    error: '更新失败',
    manual: '查看更新',
  }[phase]
  const Icon = phase === 'ready' || phase === 'installing' ? IconRefresh :
    phase === 'error' || phase === 'manual' ? IconInfo : IconDownload
  const details = !action && phase !== 'installing'
  const title = [label, latestVersion && 'XW Code ' + latestVersion, details && '查看详情'].filter(Boolean).join(' · ')

  async function activate() {
    try {
      if (action && latestVersion && window.desktopChrome?.requestUpdate) {
        setConfirming(phase)
        await window.desktopChrome.requestUpdate(phase, latestVersion)
      } else {
        await window.desktopSettings?.open('about')
      }
    } catch (error) {
      onError(error)
    } finally {
      setConfirming(undefined)
    }
  }
  return (
    <button className="desktop-update" type="button" title={title} aria-label={title}
      disabled={phase === 'installing' || confirming === phase} onClick={() => void activate()}>
      <Icon size={15}/><span>{label}</span>
    </button>
  )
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
      // Returning within either connection subpage reuses its existing parent entry.
      const current = previous.pages[previous.index].section
      if (page.section === 'hosts' && (current === 'endpoints' || current?.startsWith('hosts/')) &&
        previous.pages[previous.index - 1]?.section === 'hosts') return { ...previous, index: previous.index - 1 }
      const pages = [...previous.pages.slice(0, previous.index + 1), page]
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
      <DesktopUpdateButton onError={onError}/>
    </div>
  )
}
