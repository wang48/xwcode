import { useLayoutEffect, useRef, useState } from 'react'
import type { AgentBackend, AgentBackendStatus, CreateSessionOptions, WorkspaceInfo } from '../lib/types'
import type { ClaudeMode } from '../lib/host-runtime-capabilities.js'
import { backendLabel, claudeModeHint } from './backend'
import { errorMessage } from './errors'
import { IconX } from './icons'
import { isDialogBackdrop } from './dialog-backdrop'

type Source = NonNullable<CreateSessionOptions['backend']>
const sources: Source[] = ['codex', 'harness', 'claude']

interface Props {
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
  const [selection, setSelection] = useState<string>()
  const previousWorkspace = workspaces.find(item => item.workspaceId === currentWorkspace?.workspaceId)
  const selected = selection ?? previousWorkspace?.workspaceId ?? workspaces[0]?.workspaceId ?? (source === 'harness' ? '' : ':custom')
  const [customPath, setCustomPath] = useState('')
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  useLayoutEffect(() => { dialog.current?.showModal() }, [])

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    if (pending || !writable(source)) return
    const workspace = workspaces.find(item => item.workspaceId === selected)
    const cwd = selected === ':custom' ? customPath.trim() : workspace?.path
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
  } else if (!writable(source)) {
    content = source === 'claude' ? <section>
        <p role="status">{claudeModeHint(claudeMode)}</p>
        {claudeMode !== 'unavailable' && <details><summary>在主机上手动安装 ACP 适配器</summary>
          <pre>npm install -g @agentclientprotocol/claude-agent-acp</pre>
          <p>在原电脑上登录 Claude Code CLI，重启 XW Code。已启用「Claude 桌面端」时，请停用后重新启用，确认工具权限。</p>
        </details>}
      </section> : <p role="status">当前主机未启用此服务。</p>
  } else {
    content = <form onSubmit={submit}>
        <label>工作目录<select value={selected} onChange={event => { setSelection(event.target.value); setError('') }}>
          {source === 'harness' && <option value="">主机默认目录</option>}
          {workspaces.map(item => <option key={item.workspaceId} value={item.workspaceId}>{item.path}</option>)}
          <option value=":custom">输入主机目录</option>
        </select></label>
        {selected === ':custom' && <label>主机目录路径<input autoComplete="off" value={customPath} onChange={event => setCustomPath(event.target.value)} /></label>}
        {error && <p role="alert">{error}</p>}
        <button className="btn-primary" type="submit" disabled={pending}>{pending ? '正在创建…' : '创建会话'}</button>
      </form>
  }

  return <dialog ref={dialog} className="about-dialog host-action-dialog" aria-labelledby="host-action-title"
    onClose={props.onClose} onCancel={event => { if (pending) event.preventDefault() }}
    onClick={event => { if (!pending && isDialogBackdrop(event)) dialog.current?.close() }}>
    <article>
      <header>
        <div><h2 id="host-action-title">新建会话</h2><p>{hostName}</p></div>
        <button className="icon-btn" type="button" aria-label="关闭" disabled={pending} onClick={() => dialog.current?.close()}><IconX size={18} /></button>
      </header>
      <div className="host-source-picker" role="group" aria-label="选择服务">
        {choices.map(item => <button type="button" key={item} data-testid={'choose-' + item}
          aria-pressed={source === item} disabled={pending} onClick={() => { setSource(item); setSelection(undefined); setError('') }}>{backendLabel(item)}</button>)}
      </div>
      {content}
    </article>
  </dialog>
}
