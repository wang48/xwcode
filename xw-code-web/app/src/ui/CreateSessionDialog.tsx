import { useLayoutEffect, useRef, useState } from 'react'
import type { AgentBackend, AgentBackendStatus, CreateSessionOptions, WorkspaceInfo } from '../lib/types'
import type { ClaudeMode } from '../lib/host-runtime-capabilities.js'
import { backendLabel } from './backend'
import { ClaudeAccessNotice } from './ClaudeAccessNotice'
import { errorMessage } from './errors'
import { IconX } from './icons'
import { isDialogBackdrop } from './dialog-backdrop'

type Source = NonNullable<CreateSessionOptions['backend']>
const sources: Source[] = ['codex', 'harness', 'claude']
type LocationChoice = { id: string; path: string; reason: string }

function initialLocation(items: WorkspaceInfo[], source: Source, current?: WorkspaceInfo): LocationChoice {
  const same = items.find(item => item.path === current?.path && item.workspaceId === current.workspaceId)
  const item = same ?? items[0]
  if (item) return { id: item.workspaceId, path: item.path, reason: same ? '沿用当前会话目录' : '默认选中此来源的首个目录' }
  return source === 'harness' ? { id: '', path: '', reason: '由 DSH 在目标电脑上选择目录' }
    : { id: ':custom', path: '', reason: '请输入目标电脑上的完整路径' }
}

interface Props {
  hostId: string
  hostName: string
  statuses: AgentBackendStatus[]
  visibleSources: AgentBackend[]
  workspaces: WorkspaceInfo[]
  currentWorkspace: WorkspaceInfo | undefined
  currentBackend: AgentBackend | undefined
  claudeMode: ClaudeMode
  onCreate: (options: CreateSessionOptions) => Promise<void>
  onClose: () => void
}

export function CreateSessionDialog(props: Props) {
  const { hostName, statuses, visibleSources, currentBackend, currentWorkspace, claudeMode } = props
  const dialog = useRef<HTMLDialogElement>(null)
  const available = (source: Source) => statuses.some(item => item.backend === source && item.available)
  const choices = sources.filter(source => visibleSources.includes(source))
  const writable = (source: Source) => available(source) && (source !== 'claude' || claudeMode === 'acp')
  const [requestedSource, setSource] = useState<Source>()
  const source = requestedSource ?? choices.find(item => item === currentBackend && writable(item)) ?? choices.find(writable) ?? choices[0] ?? 'harness'
  const workspaces = props.workspaces.filter(item => (item.backend ?? 'harness') === source && item.path)
  // Keep choices inside this dialog and freeze the actual path, not just
  // the backend-specific ID. A catalog refresh may replace or reorder it.
  const [locations, setLocations] = useState<Partial<Record<Source, LocationChoice>>>({})
  const [custom, setCustom] = useState<Partial<Record<Source, string>>>({})
  const customPath = custom[source] ?? ''
  const choice = locations[source] ?? initialLocation(workspaces, source,
    (currentBackend ?? 'harness') === source ? currentWorkspace : undefined)
  const workspace = workspaces.find(item => item.workspaceId === choice.id && item.path === choice.path)
  const stale = !!choice.id && ![':custom', ':choose'].includes(choice.id) && !workspace
  const selected = stale ? ':choose' : choice.id
  const cwd = selected === ':custom' ? customPath.trim() : workspace?.path
  const needsChoice = selected === ':choose'
  const [changedSource, setChangedSource] = useState(false)
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  useLayoutEffect(() => { dialog.current?.showModal() }, [])
  useLayoutEffect(() => {
    if (requestedSource === undefined && statuses.length && choices.length) setSource(source)
    if (!locations[source] && writable(source) && workspaces.length) {
      setLocations(previous => ({ ...previous, [source]: choice }))
    }
  }, [source, requestedSource, statuses.length, choices.length, choice, locations, workspaces.length])

  function switchSource(next: Source) {
    if (next === source || pending) return
    const items = props.workspaces.filter(item => (item.backend ?? 'harness') === next && item.path)
    const same = cwd && items.find(item => item.path === cwd)
    if (!locations[next]) {
      const location = same ? { id: same.workspaceId, path: same.path, reason: '沿用相同路径' }
        : { id: ':choose', path: '', reason: '来源已切换，请为此来源选择工作目录' }
      setLocations(previous => ({ ...previous, [next]: location }))
    }
    setSource(next)
    setChangedSource(true)
    setError('')
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    if (pending || !writable(source) || needsChoice || !choices.includes(source)) return
    if (selected === ':custom' && (!cwd || !/^(?:[A-Za-z]:[\\/]|\/|\\\\)/.test(cwd))) {
      setError('请输入主机上已有目录的完整路径。')
      return
    }
    setPending(true)
    setError('')
    try {
      await props.onCreate({ backend: source, ...(workspace && { workspaceId: workspace.workspaceId }), ...(cwd && { cwd }) })
    } catch (failure) {
      setError(errorMessage(failure, '新建会话失败'))
      setPending(false)
    }
  }

  let content
  if (!statuses.length) {
    content = <p role="status">正在检查主机支持的服务…</p>
  } else if (!choices.includes(source)) {
    content = <p role="status">当前来源已隐藏，请选择其他来源。</p>
  } else if (!writable(source)) {
    content = source === 'claude' ? <ClaudeAccessNotice hostId={props.hostId} mode={claudeMode}
      reason={statuses.find(item => item.backend === 'claude')?.reason} onSettingsOpened={() => dialog.current?.close()} />
      : <p role="status">当前主机未启用此服务。</p>
  } else {
    content = <form onSubmit={submit} aria-busy={pending}>
        <label>工作目录<select value={selected} disabled={pending} aria-describedby="create-destination" onChange={event => {
          const id = event.target.value
          const path = workspaces.find(item => item.workspaceId === id)?.path ?? ''
          setLocations(previous => ({ ...previous, [source]: { id, path, reason: id === '' ? '由 DSH 在目标电脑上选择目录' : '本次选择' } }))
          setError('')
        }}>
          {needsChoice && <option value=":choose" disabled>请选择工作目录</option>}
          {source === 'harness' && <option value="">主机默认目录</option>}
          {workspaces.map(item => <option key={item.workspaceId} value={item.workspaceId}>{item.path}</option>)}
          <option value=":custom">输入主机目录</option>
        </select></label>
        {selected === ':custom' && <label>主机目录路径<input autoComplete="off" spellCheck={false} disabled={pending}
          value={customPath} onChange={event => {
            // An empty catalog can offer a path field before its first page
            // arrives. Once the user starts typing, keep that explicit choice.
            if (!locations[source]) setLocations(previous => ({ ...previous, [source]: choice }))
            setCustom({ ...custom, [source]: event.target.value })
            setError('')
          }} /></label>}
        <div id="create-destination" data-testid="create-context" className="create-destination" role="status" aria-atomic="true">
          <strong>{hostName} · {backendLabel(source)}</strong>
          {cwd && <bdi dir="auto">{cwd}</bdi>}
          <span>{stale ? '目录已移除或路径已变更，请重新选择。' : needsChoice ? choice.reason :
            changedSource && selected ? '窗口关闭前，各来源分别记住自己的目录。' : choice.reason}</span>
        </div>
        {error && <p role="alert">{error}</p>}
        <button className="btn-primary" type="submit" disabled={pending || needsChoice || !choices.includes(source)}>
          {pending ? '正在创建…' : '创建会话'}
        </button>
      </form>
  }

  return <dialog ref={dialog} className="about-dialog host-action-dialog" aria-labelledby="host-action-title"
    onClose={props.onClose} onCancel={event => { if (pending) event.preventDefault() }}
    onClick={event => { if (!pending && isDialogBackdrop(event)) dialog.current?.close() }}>
    <article>
      <header>
        <div><h2 id="host-action-title">新建会话</h2><p>目标电脑 · {hostName}</p></div>
        <button className="icon-btn" type="button" aria-label="关闭" disabled={pending} onClick={() => dialog.current?.close()}><IconX size={18} /></button>
      </header>
      <div className="host-source-picker" role="group" aria-label="会话来源">
        {choices.map(item => <button type="button" key={item} data-testid={'choose-' + item}
          aria-pressed={source === item} disabled={pending} onClick={() => switchSource(item)}>{backendLabel(item)}</button>)}
      </div>
      {content}
    </article>
  </dialog>
}
