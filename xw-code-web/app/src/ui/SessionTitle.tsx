import { useId, type ReactNode } from 'react'
import { IconFolder } from './icons'

export function SessionTitle({ title, subtitle, path, singleLine, children }: { title: string; subtitle: string; path?: string; singleLine: boolean; children?: ReactNode }) {
  const popoverId = useId()
  const details = [title, subtitle, path].filter(Boolean).join('\n')
  return (
    <>
      <button type="button" className="session-heading" data-testid="chat-title"
        title={details} popoverTarget={popoverId}
        aria-label={['查看会话信息：' + title, subtitle].filter(Boolean).join('，')}>
        {singleLine && <IconFolder size={16} />}
        <span className="chat-title">{title}</span>
        {!singleLine && subtitle && <span className="chat-sub" title={path}>{subtitle}</span>}
      </button>
      <div key={title} id={popoverId} className="full-session-title" popover="auto">
        {title}
        {subtitle && <div className="session-title-meta">{subtitle}</div>}
        {path && <div className="session-title-path">{path}</div>}
        {children}
      </div>
    </>
  )
}
