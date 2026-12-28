import { useEffect, useState, type MouseEvent } from 'react'
import type { AgentBackend } from '../lib/types.js'
import { BACKEND_META } from './backend.js'
import { IconArrowDown, IconCheck, IconGrip, IconSourceOrder } from './icons'
import type { SessionGroup, SourceNotices } from './session-groups.js'
import { useSourceOrder } from './source-order'

export function useSessionSourceOrder(groups: SessionGroup[], notices: SourceNotices, query: string) {
  const { sourceOrder, moveSource } = useSourceOrder()
  const [editing, setEditing] = useState(false)
  const sources = sourceOrder.filter(source => groups.some(group => group.backend === source) || notices[source])
  // Sorting replaces the list. Never leave a filtered list behind an empty
  // order editor, or let a search change the saved order of only some sources.
  const sortable = !query && sources.length > 1
  useEffect(() => { if (!sortable) setEditing(false) }, [sortable])
  return { sources, sortable, editing: sortable && editing, setEditing, moveSource }
}

type SourceOrder = ReturnType<typeof useSessionSourceOrder>

export function SourceOrderToggle({ order }: { order: SourceOrder }) {
  if (!order.sortable) return null
  const label = order.editing ? '完成排序' : '调整来源顺序'
  return <button type="button" className="source-order-toggle" title={label} aria-label={label}
    aria-pressed={order.editing} onClick={() => order.setEditing(!order.editing)}>
    {order.editing ? <IconCheck size={16} /> : <IconSourceOrder size={16} />}
  </button>
}

export function SourceOrderEditor({ order: { sources, moveSource } }: { order: SourceOrder }) {
  const [dragged, setDragged] = useState<AgentBackend>()
  const [over, setOver] = useState<AgentBackend>()
  const [announcement, setAnnouncement] = useState('')

  function move(source: AgentBackend, target: AgentBackend | undefined) {
    if (!target || source === target) return
    moveSource(source, target, sources)
    setAnnouncement(`${BACKEND_META[source].label} 已移至第 ${sources.indexOf(target) + 1} 位，共 ${sources.length} 个来源`)
  }

  function endDrag() {
    setDragged(undefined)
    setOver(undefined)
  }

  function step(event: MouseEvent<HTMLButtonElement>, index: number, direction: -1 | 1) {
    const to = index + direction
    move(sources[index]!, sources[to])
    if (event.detail === 0 && (to === 0 || to === sources.length - 1)) {
      // Keep keyboard focus on the moved source when this arrow becomes disabled.
      const row = event.currentTarget.closest('li')
      requestAnimationFrame(() => row?.querySelector<HTMLButtonElement>('button:enabled')?.focus())
    }
  }

  return <div className="session-list" data-testid="session-list">
    <ul className="source-order-list" aria-label="会话来源顺序">
      {sources.map((source, index) => {
        const label = BACKEND_META[source].label
        const drop = dragged && dragged !== source && over === source
          ? sources.indexOf(dragged) < index ? 'after' : 'before'
          : undefined
        return <li key={source} className="source-order-row" data-source={source} draggable
          data-dragging={dragged === source || undefined} data-drop={drop}
          onDragStart={event => {
            event.dataTransfer.effectAllowed = 'move'
            event.dataTransfer.setData('text/plain', label)
            setDragged(source)
          }}
          onDragOver={event => {
            if (!dragged) return
            event.preventDefault()
            event.dataTransfer.dropEffect = 'move'
            setOver(source)
          }}
          onDragLeave={event => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(undefined)
          }}
          onDrop={event => {
            if (!dragged) return
            event.preventDefault()
            move(dragged, source)
            endDrag()
          }}
          onDragEnd={endDrag}>
          <IconGrip className="source-order-grip" size={14} />
          <span className="source-order-name">{label}</span>
          <button type="button" className="source-order-step" aria-label={`上移 ${label}`} title="上移"
            disabled={index === 0} onClick={event => step(event, index, -1)}>
            <IconArrowDown size={15} style={{ transform: 'rotate(180deg)' }} />
          </button>
          <button type="button" className="source-order-step" aria-label={`下移 ${label}`} title="下移"
            disabled={index === sources.length - 1} onClick={event => step(event, index, 1)}>
            <IconArrowDown size={15} />
          </button>
        </li>
      })}
    </ul>
    <span className="sr-only" role="status">{announcement}</span>
  </div>
}
