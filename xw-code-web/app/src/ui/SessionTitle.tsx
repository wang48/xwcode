import { useEffect, useId, useRef, useState } from 'react'
import { IconFolder } from './icons'

export function SessionTitle({ title, subtitle, path, singleLine }: { title: string; subtitle: string; path?: string; singleLine: boolean }) {
  const titleText = useRef<HTMLSpanElement>(null)
  const popoverId = useId()
  const [clipped, setClipped] = useState(false)

  useEffect(() => {
    const element = titleText.current
    if (singleLine || !element) return
    const measure = () => setClipped(element.scrollWidth > element.clientWidth + 1)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [title, subtitle, singleLine])

  const details = singleLine ? [title, subtitle, path].filter(Boolean).join('\n') : title
  const label = singleLine ? '查看会话信息' : '查看完整会话标题'
  return (
    <>
      <button type="button" className="session-heading" data-testid="chat-title"
        title={details} disabled={!singleLine && !clipped} popoverTarget={popoverId}
        aria-label={[singleLine || clipped ? label + '：' + title : title, subtitle].filter(Boolean).join('，')}>
        {singleLine && <IconFolder size={16} />}
        <span className="chat-title" ref={titleText}>{title}</span>
        {!singleLine && subtitle && <span className="chat-sub" title={path}>{subtitle}</span>}
      </button>
      <div key={title} id={popoverId} className="full-session-title" popover="auto">
        {title}
        {singleLine && subtitle && <div className="session-title-meta">{subtitle}</div>}
        {singleLine && path && <div className="session-title-path">{path}</div>}
      </div>
    </>
  )
}
