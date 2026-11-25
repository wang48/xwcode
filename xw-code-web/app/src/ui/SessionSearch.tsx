import { useRef } from 'react'
import { IconSearch, IconX } from './icons'

interface SessionSearchProps {
  query: string
  onQueryChange(value: string): void
  onClose?(): void
}

export function SessionSearch({ query, onQueryChange, onClose }: SessionSearchProps) {
  const input = useRef<HTMLInputElement>(null)
  const actionLabel = onClose ? '关闭搜索' : '清空搜索'
  function reset() {
    if (onClose) onClose()
    else {
      onQueryChange('')
      input.current?.focus()
    }
  }
  return <div className="topbar-search" role="search" aria-label="会话搜索">
    <IconSearch size={15} className="search-icon" />
    <input ref={input} data-testid="session-search" type="search" autoFocus={!!onClose} value={query}
      placeholder="搜索会话或工作区" aria-label="搜索会话"
      onChange={event => onQueryChange(event.target.value)}
      onKeyDown={event => {
        if (event.key !== 'Escape' || event.nativeEvent.isComposing) return
        event.preventDefault()
        reset()
      }} />
    {(onClose || query) && <button type="button" className="input-action" aria-label={actionLabel} title={actionLabel} onClick={reset}>
      <IconX size={14} />
    </button>}
  </div>
}
