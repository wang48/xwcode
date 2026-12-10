import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react'
import { IconChevronDown } from './icons'

interface Suggestion { value: string; detail?: string }

interface Props {
  id: string
  label: string
  icon: ReactNode
  inputRef: RefObject<HTMLInputElement | null>
  type: 'url' | 'email'
  placeholder: string
  value: string
  disabled: boolean
  suggestions: Suggestion[]
  onChange: (value: string) => void
  onSelect: (value: string) => void
  openNativePicker?: () => void
}

export function LoginSuggestionField({
  id, label, icon, inputRef, type, placeholder, value, disabled, suggestions, onChange, onSelect, openNativePicker,
}: Props) {
  const listId = useId()
  const [open, setOpen] = useState(false)
  const [filter, setFilter] = useState('')
  const [active, setActive] = useState(-1)
  const list = useRef<HTMLUListElement>(null)
  const options = suggestions.filter(item => item.value.toLowerCase().includes(filter.trim().toLowerCase()))
  const expanded = open && !disabled && options.length > 0
  const highlighted = expanded ? options[active] : undefined

  function showAll() {
    setFilter('')
    setActive(-1)
    setOpen(true)
  }

  function select(next: string) {
    onSelect(next)
    inputRef.current?.focus({ preventScroll: true })
    setOpen(false)
    setActive(-1)
  }

  useEffect(() => {
    if (highlighted) list.current?.children[active]?.scrollIntoView({ block: 'nearest' })
  }, [active, highlighted?.value])

  return <div className="field login-suggestion-field" onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false)
  }}>
    <label className="field-label" htmlFor={id}>{label}</label>
    <div className="input-wrap">
      {icon}
      <input id={id} data-testid={id} ref={inputRef} type={type === 'url' ? 'text' : 'email'}
        inputMode={type} autoComplete={type === 'url' ? 'off' : 'username'} spellCheck={false}
        role="combobox" aria-autocomplete="list" aria-expanded={expanded}
        aria-controls={expanded ? listId : undefined}
        aria-activedescendant={highlighted ? listId + '-' + active : undefined}
        placeholder={placeholder} value={value} disabled={disabled}
        onFocus={showAll}
        onClick={() => { if (openNativePicker) openNativePicker(); else if (!expanded) showAll() }}
        onChange={event => {
          const next = event.currentTarget.value
          onChange(next)
          setFilter(next)
          setActive(-1)
          setOpen(true)
        }}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing) return
          if (event.key === 'Escape' && expanded) {
            event.preventDefault()
            event.stopPropagation()
            setOpen(false)
          } else if (openNativePicker && event.key === 'ArrowDown') {
            event.preventDefault()
            openNativePicker()
          } else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && suggestions.length) {
            event.preventDefault()
            const count = expanded ? options.length : suggestions.length
            if (!expanded) showAll()
            const index = expanded ? active : -1
            setActive(event.key === 'ArrowDown' ? (index + 1) % count : (index > 0 ? index - 1 : count - 1))
          } else if (event.key === 'Enter' && highlighted) {
            event.preventDefault()
            select(highlighted.value)
          }
        }}
      />
      {(suggestions.length > 0 || openNativePicker) && <button type="button" className="input-action" tabIndex={-1}
        aria-label={'选择' + label} aria-expanded={expanded} disabled={disabled}
        onMouseDown={event => event.preventDefault()}
        onClick={() => {
          inputRef.current?.focus({ preventScroll: true })
          if (openNativePicker) openNativePicker()
          else if (expanded) setOpen(false)
          else showAll()
        }}><IconChevronDown size={15} /></button>}
    </div>
    {expanded && <ul className="login-suggestions" id={listId} ref={list} role="listbox" aria-label={label}>
      {options.map((item, index) => <li key={item.value} id={listId + '-' + index} role="option"
        aria-selected={index === active} onMouseDown={event => event.preventDefault()}
        onClick={() => select(item.value)}>
        <span>{item.value}</span>{item.detail && <small>{item.detail}</small>}
      </li>)}
    </ul>}
  </div>
}
