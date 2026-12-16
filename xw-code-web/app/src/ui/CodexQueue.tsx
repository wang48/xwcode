import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { parseReplies, replyPreview } from '../lib/codex-question-envelope'
import { splitAgentSessionId } from '../lib/agent-backends'
import type { CodexQueueEdit, CodexQueueItem, CodexQueueSnapshot, RemoteClient } from '../lib/types'
import { errorMessage } from './errors'
import { IconPencil, IconQueuedMessage, IconSteer, IconTrash, IconX } from './icons'
import { AsyncQuestionContext } from './CodexAsyncQuestions'
import type { PromptDraft } from './prompt-draft'

interface Props {
  client: RemoteClient
  sessionId: string
  receipt: number
  draft: PromptDraft
  ready: boolean
}

function canEdit(item: CodexQueueItem) {
  return item.canEdit === true && !item.questionIds?.length && !parseReplies(item.text)
}

function QueueEditor({ client, sessionId, draft, itemId, available, onClose }: {
  client: RemoteClient
  sessionId: string
  draft: PromptDraft
  itemId: string
  available: boolean | undefined
  onClose: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [original, setOriginal] = useState<CodexQueueEdit>()
  const [restored] = useState(() => {
    const edit = draft.snapshot().queueEdit
    return edit?.itemId === itemId ? edit : undefined
  })
  const [text, setText] = useState(restored?.text ?? '')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const inFlight = useRef(false)
  useLayoutEffect(() => { dialog.current?.showModal() }, [])

  useEffect(() => {
    if (!available || original) return
    let active = true
    // The queue list contains previews. Never use a preview as the editable source.
    client.readCodexQueueEdit?.(sessionId, itemId).then(value => {
      if (!active) return
      if (restored && restored.revision !== value.revision) {
        setError('排队消息已更改。请复制保留的文字，重新打开后核对。')
        return
      }
      setOriginal(value)
      if (!restored) setText(value.text)
    }).catch(error => {
      if (active) setError(errorMessage(error, '未能读取排队消息，请重新打开。'))
    })
    return () => { active = false }
  }, [client, sessionId, itemId, available, original, restored])

  const warning = error || (available === false && !saving ? '这条消息已离开队列或无法再编辑。可复制保留的文字。'
    : text.length > 256 * 1024 ? '消息过长，请缩短后保存。'
    : parseReplies(text) ? '不能把排队消息改成问题回复。' : '')
  // A failed write may already have reached Codex. Require a fresh revision before another attempt.
  const canSave = !!available && !!original && text !== original.text && !!text.trim() && !warning && !saving
  async function save() {
    if (!canSave || !original || inFlight.current || !client.updateCodexQueue) return
    inFlight.current = true
    setSaving(true)
    try {
      await client.updateCodexQueue(sessionId, itemId, text, original.revision)
      dialog.current?.close()
    } catch (error) {
      setError(errorMessage(error, '保存失败，请重新打开排队消息。'))
      setSaving(false)
    }
  }

  return createPortal(<dialog className="about-dialog host-action-dialog codex-queue-editor" ref={dialog}
    aria-label="编辑消息" onClose={onClose} onCancel={event => { if (saving) event.preventDefault() }}>
    <article>
      <header><h2>编辑消息</h2></header>
      {(original || restored) && <textarea aria-label="排队消息内容" autoFocus value={text}
        readOnly={!original || saving || !!error || !available}
        onChange={event => {
          if (!original) return
          const next = event.currentTarget.value
          setText(next)
          draft.update({ queueEdit: next === original.text ? undefined : { itemId, text: next, revision: original.revision } })
        }} />}
      {original && original.imageCount > 0 && <p>保留原有的 {original.imageCount} 张图片</p>}
      {!original && !warning && <p role="status">正在读取消息…</p>}
      {warning && <p role="alert">{warning}</p>}
      <div className="codex-queue-editor-actions">
        <button type="button" className="btn-ghost" disabled={saving} onClick={() => dialog.current?.close()}>取消</button>
        <button type="button" className="btn-primary" disabled={!canSave} onClick={() => void save()}>
          {saving ? '保存中…' : '保存'}
        </button>
      </div>
    </article>
  </dialog>, document.body)
}

function unavailableDescription(item: CodexQueueItem) {
  switch (item.steerUnavailableReason) {
    case 'external': return '请在运行本轮的 Codex 窗口点「引导」，或等待这条消息按顺序发送。'
    case 'idle': return '当前没有正在生成的回复，这条消息会按顺序发送。'
    case 'waiting': return '本轮正在等待批准或输入，处理后可再试引导。'
    case 'unsupportedInput': return '这条消息含有只能在原 Codex 窗口引导的内容。'
    default: return '当前主机暂未提供可引导的轮次，消息仍在队列中。'
  }
}

export function CodexQueue({ client, sessionId, receipt, draft, ready }: Props) {
  const questions = useContext(AsyncQuestionContext)
  const receiveQueue = questions?.receiveQueue
  const [items, setItems] = useState<CodexQueueSnapshot['items']>([])
  const [readError, setReadError] = useState(false)
  const [actionError, setActionError] = useState('')
  const [showReasonFor, setShowReasonFor] = useState<string>()
  const [legacyReceipt, setLegacyReceipt] = useState(false)
  const [busyId, setBusyId] = useState<string>()
  const [editor, setEditor] = useState(() => {
    const edit = draft.snapshot().queueEdit
    return edit ? { id: edit.itemId, client } : undefined
  })
  const [loaded, setLoaded] = useState(false)
  const [revision, setRevision] = useState(0)
  const [localHostId, setLocalHostId] = useState<string>()
  const hostId = client.hostRuntimeCapabilities?.()?.hostDeviceId
  const { nativeId } = splitAgentSessionId(sessionId)
  const desktop = window.desktopShell
  const showExternal = items.some(item => item.id === showReasonFor && item.steerUnavailableReason === 'external')
  const canOpenOriginal = desktop?.openCodexThread && hostId && localHostId === hostId &&
    /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(nativeId)
  const acknowledged = useRef(receipt)
  const actionInFlight = useRef(false)
  const scope = useRef<object | null>(null)
  const refresh = () => setRevision(value => value + 1)

  useEffect(() => {
    scope.current = {}
    return () => { scope.current = null }
  }, [client, sessionId])

  useEffect(() => {
    if (!showExternal || !desktop?.openCodexThread || !hostId) return
    let active = true
    desktop.getHostStatus().then(status => {
      if (active) setLocalHostId(status.hostDeviceId)
    }).catch(() => { if (active) setLocalHostId(undefined) })
    return () => { active = false }
  }, [desktop, hostId, showExternal])

  useEffect(() => {
    if (!legacyReceipt) return
    const timer = setTimeout(() => setLegacyReceipt(false), 6000)
    return () => clearTimeout(timer)
  }, [legacyReceipt, receipt])

  useEffect(() => {
    if (!ready) return
    let stopped = false
    let reading = false
    let changedDuringRead = false
    let hasPending = false
    let timer: ReturnType<typeof setTimeout>

    async function read() {
      clearTimeout(timer)
      if (stopped || document.hidden || busyId) return
      if (reading) { changedDuringRead = true; return }
      reading = true
      changedDuringRead = false
      let delay = 15000
      try {
        const snapshot = await client.codexQueue?.(sessionId)
        if (stopped) return
        const rows = snapshot?.supported ? snapshot.items : []
        receiveQueue?.(snapshot ?? { supported:false, items:[] })
        hasPending = rows.length > 0
        setItems(rows)
        setLoaded(true)
        setReadError(false)
        if (snapshot?.supported) {
          setLegacyReceipt(false)
        } else if (receipt > acknowledged.current) {
          setLegacyReceipt(true)
        }
        acknowledged.current = receipt
        if (rows.length) delay = 2000
      } catch {
        if (!stopped) {
          setReadError(true)
          receiveQueue?.(undefined)
        }
      } finally {
        reading = false
        if (!stopped && !document.hidden && client.codexQueue) timer = setTimeout(read, changedDuringRead ? 0 : delay)
      }
    }

    void read()
    const unsubscribe = client.onEvent(event => {
      if ((event.type === 'session/queueChanged' || (hasPending && event.type === 'session/writeControl')) && event.sessionId === sessionId) void read()
    })
    document.addEventListener('visibilitychange', read)
    return () => {
      stopped = true
      clearTimeout(timer)
      unsubscribe()
      document.removeEventListener('visibilitychange', read)
    }
  }, [client, sessionId, receipt, revision, busyId, receiveQueue, ready])

  async function manage(id: string, action: 'steer' | 'remove', expectedTurnId?: string) {
    if (actionInFlight.current || !client.manageCodexQueue) return
    const startedIn = scope.current
    actionInFlight.current = true
    setBusyId(id)
    setActionError('')
    setShowReasonFor(undefined)
    try {
      // A reconnect or a handoff can make the last queue snapshot stale.
      // Only submit the same item to the exact live turn reported by the Host.
      if (action === 'steer' && !expectedTurnId) {
        const snapshot = await client.codexQueue?.(sessionId)
        if (!startedIn || scope.current !== startedIn) return
        if (!snapshot?.supported) throw new Error('当前主机无法读取队列，请重新连接后再试。')
        setItems(snapshot.items)
        const latest = snapshot.items.find(item => item.id === id)
        if (!latest) return
        if (!latest.canSteer || !latest.turnId) {
          setShowReasonFor(id)
          return
        }
        expectedTurnId = latest.turnId
      }
      const changed = await client.manageCodexQueue(sessionId, id, action, expectedTurnId)
      if (!startedIn || scope.current !== startedIn) return
      if (action === 'remove' && changed === true) questions?.removedQueueItem(id)
      setItems(previous => previous.filter(item => item.id !== id))
    } catch (error) {
      setActionError(errorMessage(error, action === 'steer' ? '引导失败，请重试。' : '删除失败，请重试。'))
    } finally {
      actionInFlight.current = false
      setBusyId(undefined)
      refresh()
    }
  }

  const showReadError = readError && (items.length > 0 || receipt > acknowledged.current)
  const editId = editor?.client === client ? editor.id : undefined
  if (!items.length && !legacyReceipt && !showReadError && !actionError && !editId) return null
  return (
    <section className="codex-queue" aria-label="待处理消息">
      {items.length > 0 && <ul className="codex-queue-list" aria-live="polite" aria-relevant="additions removals">
        {items.map(item => {
          const steerAvailable = Boolean(!readError && client.manageCodexQueue && item.canSteer && item.turnId)
          const reason = unavailableDescription(item)
          const legacyReplies = item.questionIds ? undefined : parseReplies(item.text)
          const preview = legacyReplies ? replyPreview(legacyReplies) : item.text
          return (
            <li className="codex-queue-item" key={item.id}>
              <IconQueuedMessage className="codex-queue-symbol" size={15} />
              <span className="codex-queue-preview" title={preview}>
                {(preview || item.imageCount === 0) && <span className="codex-queue-text">{preview || '排队消息'}</span>}
                {item.imageCount > 0 && <span className="codex-queue-images">{item.imageCount} 张图片</span>}
              </span>
              <span className="codex-queue-actions" aria-busy={busyId === item.id}>
                <button type="button" title={steerAvailable ? '引导当前回复' : '重新检查能否引导当前回复'}
                  disabled={!!busyId || !client.manageCodexQueue}
                  onClick={() => void manage(item.id, 'steer', steerAvailable ? item.turnId : undefined)}>
                  <IconSteer size={15} />引导
                </button>
                {client.readCodexQueueEdit && client.updateCodexQueue && canEdit(item) &&
                  <button type="button" title="编辑消息" aria-label="编辑消息" aria-haspopup="dialog"
                    disabled={!!busyId || readError} onClick={() => {
                      setActionError('')
                      setShowReasonFor(undefined)
                      setEditor({ id: item.id, client })
                    }}>
                    <IconPencil size={16} />
                  </button>}
                {client.manageCodexQueue && item.canRemove && <button type="button" title="删除排队消息" aria-label="删除排队消息" disabled={!!busyId || readError} onClick={() => void manage(item.id, 'remove')}>
                  <IconTrash size={16} />
                </button>}
              </span>
              {!steerAvailable && showReasonFor === item.id && <div className="codex-queue-reason">
                <span role="status">{reason}</span>
                {item.steerUnavailableReason === 'external' && canOpenOriginal && <button type="button"
                  onClick={() => desktop.openCodexThread!(hostId, nativeId).catch(error => setActionError(errorMessage(error, '未能打开原会话。')))}>
                  打开原会话
                </button>}
              </div>}
            </li>
          )
        })}
      </ul>}
      {legacyReceipt && <div className="codex-queue-feedback" role="status">
        <span>已提交原窗口，当前主机未提供队列明细。</span>
        <button type="button" aria-label="关闭回执" onClick={() => setLegacyReceipt(false)}><IconX size={14} /></button>
      </div>}
      {showReadError && <div className="codex-queue-feedback" role="status">
        <span>暂时无法同步排队消息。</span><button type="button" onClick={refresh}>重试</button>
      </div>}
      {actionError && <div className="codex-queue-feedback" role="alert">
        <span>{actionError}</span>
        <button type="button" aria-label="关闭队列错误" onClick={() => setActionError('')}><IconX size={14} /></button>
      </div>}
      {editId && <QueueEditor key={editId} client={client} sessionId={sessionId} draft={draft} itemId={editId}
        available={loaded && ready && !readError ? items.some(item => item.id === editId && canEdit(item)) : undefined}
        onClose={() => { draft.update({ queueEdit: undefined }); setEditor(undefined); refresh() }} />}
    </section>
  )
}
