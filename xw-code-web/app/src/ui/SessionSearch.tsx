import { useRef } from 'react'
import { IconSearch, IconX } from './icons'

interface SessionSearchProps {
  query: string
  onQueryChange(value: string): void
  onClose?(): void
  archived?: boolean
}

export function SessionSearch({ query, onQueryChange, onClose, archived = false }: SessionSearchProps) {
  const input = useRef<HTMLInputElement>(null)
  const actionLabel = onClose ? '关闭搜索' : '清空搜索'
  function reset() {
    if (onClose) onClose()
    else {
      onQueryChange('')
      input.current?.focus()
    }
  }
  return <div className={archived ? 'topbar-search input-wrap' : 'topbar-search'} role="search"
    aria-label={archived ? '归档会话搜索' : '会话搜索'}>
    <IconSearch size={15} className="search-icon" />
    <input ref={input} data-testid={archived ? 'archive-search' : 'session-search'} type="search" autoFocus={!!onClose} value={query}
      placeholder={archived ? '搜索标题、目录或会话 ID' : '搜索会话或工作区'} aria-label={archived ? '搜索已归档会话' : '搜索会话'}
      onChange={event => onQueryChange(event.target.value)}
      onKeyDown={event => {
        if (event.key !== 'Escape' || event.nativeEvent.isComposing || (!query && !onClose)) return
        event.preventDefault()
        reset()
      }} />
    {(onClose || query) && <button type="button" className="input-action" aria-label={actionLabel} title={actionLabel} onClick={reset}>
      <IconX size={14} />
    </button>}
  </div>
}
