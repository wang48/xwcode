import { useRef, type RefObject } from 'react'
import { IconSearch, IconX } from './icons'

interface SessionSearchProps {
  query: string
  onQueryChange(value: string): void
  onClose?(): void
  onOpenMatch?: (() => void) | undefined
  inputRef?: RefObject<HTMLInputElement | null>
  archived?: boolean
}

export function SessionSearch({ query, onQueryChange, onClose, onOpenMatch, inputRef, archived = false }: SessionSearchProps) {
  const localInput = useRef<HTMLInputElement>(null)
  const input = inputRef ?? localInput
  const desktop = !archived && !onClose
  const mac = desktop && /Mac/.test(navigator.platform)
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
    <input ref={input} data-testid={archived ? 'archive-search' : 'session-search'} type="search" value={query}
      aria-keyshortcuts={desktop ? mac ? 'Meta+K' : 'Control+K' : undefined}
      aria-description={desktop ? '按上下方向键选择会话，回车打开' : undefined}
      enterKeyHint={onOpenMatch ? 'go' : 'search'}
      placeholder={archived ? '搜索标题、目录或会话 ID' : '搜索会话或工作区'} aria-label={archived ? '搜索已归档会话' : '搜索会话'}
      onChange={event => onQueryChange(event.target.value)}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return
        if (event.key === 'Enter' && onOpenMatch) {
          event.preventDefault()
          onOpenMatch()
          return
        }
        if (event.key !== 'Escape' || (!query && !onClose)) return
        event.preventDefault()
        reset()
      }} />
    {onOpenMatch && <kbd className="search-open-hint" title="按回车打开此会话">↵</kbd>}
    {desktop && !query && <kbd className="session-shortcut" aria-hidden="true">{mac ? '⌘ K' : 'Ctrl K'}</kbd>}
    {(onClose || query) && <button type="button" className="input-action" aria-label={actionLabel} title={actionLabel} onClick={reset}>
      <IconX size={14} />
    </button>}
  </div>
}
