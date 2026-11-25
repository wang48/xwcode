import { useEffect, useId, useRef, useState } from 'react'

export function SessionTitle({ title, subtitle, path }: { title: string; subtitle: string; path?: string }) {
  const titleText = useRef<HTMLSpanElement>(null)
  const popoverId = useId()
  const [clipped, setClipped] = useState(false)

  useEffect(() => {
    const element = titleText.current
    if (!element) return
    const measure = () => setClipped(element.scrollWidth > element.clientWidth + 1)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [title, subtitle])

  return (
    <>
      <button type="button" className="session-heading" data-testid="chat-title"
        title={title} disabled={!clipped} popoverTarget={popoverId}
        aria-label={[clipped ? '查看完整会话标题：' + title : title, subtitle].filter(Boolean).join('，')}>
        <span className="chat-title" ref={titleText}>{title}</span>
        {subtitle && <span className="chat-sub" title={path}>{subtitle}</span>}
      </button>
      <div key={title} id={popoverId} className="full-session-title" popover="auto">
        {title}
      </div>
    </>
  )
}
