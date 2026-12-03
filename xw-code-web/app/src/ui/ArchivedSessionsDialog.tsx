import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { AgentBackend, RemoteClient, SessionInfo } from '../lib/types.js'
import { backendLabel } from './backend'
import { errorMessage } from './errors'
import { IconX } from './icons'
import { isDialogBackdrop } from './dialog-backdrop'
import { formatRelativeTime } from './format'
import { SessionSearch } from './SessionSearch'

interface Props {
  client: RemoteClient
  hostName: string
  sources: AgentBackend[]
  initialSource: AgentBackend
  onRestore: (session: SessionInfo) => Promise<void>
  onClose: () => void
}

export function ArchivedSessionsDialog({ client, hostName, sources, initialSource, onRestore, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [chosen, setChosen] = useState(initialSource)
  const source = sources.includes(chosen) ? chosen : sources[0]
  const [sessions, setSessions] = useState<SessionInfo[]>()
  const [error, setError] = useState('')
  const [restoring, setRestoring] = useState('')
  const [revision, setRevision] = useState(0)
  const [query, setQuery] = useState('')
  const term = query.trim().toLowerCase()
  const results = sessions?.filter(session => !term ||
    [session.title, session.cwd, session.sessionId].some(value => value?.toLowerCase().includes(term)))
  const contextKeys = new Set<string>()
  const ambiguous = new Set<string>()
  const contextKey = (session: SessionInfo) => JSON.stringify([session.title, session.cwd])
  for (const session of sessions ?? []) {
    const key = contextKey(session)
    if (contextKeys.has(key)) ambiguous.add(key)
    contextKeys.add(key)
  }
  useLayoutEffect(() => { dialog.current?.showModal() }, [])
  useEffect(() => {
    let active = true
    setSessions(undefined)
    setError('')
    if (source) {
      client.listArchivedSessions(source).then(rows => {
        if (active) setSessions(rows)
      }).catch(reason => { if (active) setError(errorMessage(reason)) })
    }
    return () => { active = false }
  }, [client, source, revision])

  async function restore(session: SessionInfo) {
    setRestoring(session.sessionId)
    setError('')
    try {
      await onRestore(session)
      setSessions(rows => rows?.filter(item => item.sessionId !== session.sessionId))
    } catch (reason) { setError(errorMessage(reason)) }
    finally { setRestoring('') }
  }

  return <dialog ref={dialog} className="about-dialog host-action-dialog archived-sessions" aria-label="已归档会话"
    data-long-list={!!sessions && sessions.length > 5}
    onClose={onClose} onClick={event => { if (isDialogBackdrop(event)) dialog.current?.close() }}>
    <article>
      <header><div><h2>已归档会话</h2><p>{hostName}</p></div>
        <button type="button" className="icon-btn" aria-label="关闭" onClick={() => dialog.current?.close()}><IconX size={18} /></button>
      </header>
      {sources.length > 1 && <label>会话来源<select value={source} disabled={!!restoring}
        onChange={event => setChosen(event.target.value as AgentBackend)}>
        {sources.map(item => <option key={item} value={item}>{backendLabel(item)}</option>)}
      </select></label>}
      {error && <div role="alert">{error} <button type="button" className="btn-ghost" onClick={() => setRevision(n => n + 1)}>重试</button></div>}
      {!error && !sessions?.length && <p role="status">{source && !sessions ? '正在读取…' : '暂无已归档会话'}</p>}
      {!!sessions?.length && <SessionSearch archived query={query} onQueryChange={setQuery} />}
      {!!sessions?.length && !results?.length && <p role="status">没有与「{query.trim()}」匹配的归档会话</p>}
      {!!results?.length && <ul>{results.map(session => <li key={session.sessionId}>
        <div className="archive-row-label">
          <span>{session.title}</span>
          {session.cwd && <small dir="auto">{session.cwd}</small>}
          {ambiguous.has(contextKey(session)) && session.title !== session.sessionId
            ? <small>{session.sessionId}</small>
            : session.updatedAt !== undefined && <small>{formatRelativeTime(session.updatedAt)}</small>}
        </div>
        <button type="button" className="btn-ghost" aria-label={['恢复', session.title, session.cwd,
          ambiguous.has(contextKey(session)) && session.sessionId].filter(Boolean).join(' ')}
          disabled={!!restoring} onClick={() => void restore(session)}>
          {restoring === session.sessionId ? '正在恢复…' : '恢复'}
        </button>
      </li>)}</ul>}
    </article>
  </dialog>
}
