import { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react'
import { codexQuestionHistory, encodeCodexQuestionReplies } from '../lib/codex-question-reply'
import { parseReplies } from '../lib/codex-question-envelope'
import type { ChatMessage, CodexQueueSnapshot, RemoteClient } from '../lib/types'
import type { ComposerProps } from './Composer'
import './codex-questions.css'

type Questions = NonNullable<ChatMessage['codexAsyncQuestions']>
type Receipt = 'queued' | 'submitted'
type TrackedReceipt = { state: Receipt; rowIds?: string[]; legacyPreview?: string }
type Answer = { id: string; title: string; answer: string }

interface QuestionContext {
  answered: ReadonlySet<string>
  legacyAnswers: ReadonlyMap<string, string>
  receipt: (id: string) => Receipt | undefined
  receiveQueue: (snapshot: CodexQueueSnapshot | undefined) => void
  removedQueueItem: (rowId: string) => void
  reopenSubmitted: (ids: string[]) => void
  unavailable?: string
  send: (answers: Answer[]) => Promise<void>
}

export const AsyncQuestionContext = createContext<QuestionContext | undefined>(undefined)

export function useAsyncQuestions(messages: ChatMessage[], sessionId: string | undefined, composer: ComposerProps, client: RemoteClient): QuestionContext {
  const { answered, legacyAnswers } = useMemo(() => codexQuestionHistory(messages), [messages])
  const [receipts, setReceipts] = useState(() => new Map<string, TrackedReceipt>())
  const host = client.hostRuntimeCapabilities?.()?.hostDeviceId
  const account = client.getAccount()
  const prefix = JSON.stringify([account?.serverUrl, account?.account, host, sessionId]) + ':'
  const key = (id: string) => prefix + id
  const scope = useMemo(() => ({}), [client, prefix, composer.connected])
  const [queue, setQueue] = useState<{scope: object; failed: boolean}>()
  const generation = useRef(0)
  const [revision, setRevision] = useState(0)
  const receiveQueue = useCallback((snapshot: CodexQueueSnapshot | undefined) => {
    // Ignore a list RPC started before the latest successful submission.
    if (revision !== generation.current) return
    setQueue(previous => previous?.scope === scope && previous.failed === !snapshot ? previous : {scope, failed: !snapshot})
    if (!snapshot?.supported) return
    const rowsByQuestion = new Map<string, string[]>()
    const truncated = new Map<string, string[]>()
    for (const item of snapshot.items) {
      const ids = item.questionIds ?? parseReplies(item.text)?.map(reply => reply.questionItemId)
      if (ids) {
        for (const id of ids) {
          const k = prefix + id
          const rows = rowsByQuestion.get(k) ?? []
          rows.push(item.id)
          rowsByQuestion.set(k, rows)
        }
      } else if (item.imageCount === 0 && item.text.length === 512) {
        const rows = truncated.get(item.text) ?? []
        rows.push(item.id)
        truncated.set(item.text, rows)
      }
    }
    setReceipts(previous => {
      let next: Map<string, TrackedReceipt> | undefined
      for (const id of new Set([...previous.keys(), ...rowsByQuestion.keys()])) {
        if (!id.startsWith(prefix)) continue
        const prior = previous.get(id)
        const legacyRows = prior?.legacyPreview && truncated.get(prior.legacyPreview)
        const rowIds = [...(rowsByQuestion.get(id) ?? []), ...(legacyRows || [])]
        const state = rowIds.length ? 'queued' : 'submitted'
        if (state === prior?.state && rowIds.length === (prior.rowIds?.length ?? 0) &&
            rowIds.every((row, index) => row === prior.rowIds?.[index])) continue
        // Leaving the queue can mean Codex consumed the answer before history caught up.
        next ??= new Map(previous)
        next.set(id, {...prior, state, rowIds})
      }
      return next ?? previous
    })
  }, [scope, prefix, revision])
  const currentQueue = queue?.scope === scope ? queue : undefined
  const external = composer.observingTurn && !composer.onSteer
  const unavailable = composer.readOnly ? '请在原 Codex 窗口回答。'
    : !composer.connected ? '主机已断开，重连后即可回答。'
    : !sessionId || !composer.canSend ? '正在连接会话…'
    : client.codexQueue && !currentQueue ? '正在核对原窗口的排队回答…'
    : currentQueue?.failed ? '暂时无法确认排队回答，正在重试。'
    : external && !client.submitCodexInput && !composer.onQueueExternal ? '请在原 Codex 窗口回答。' : undefined
  return {
    answered, legacyAnswers, unavailable, receiveQueue,
    receipt: id => receipts.get(key(id))?.state,
    removedQueueItem(rowId) {
      setReceipts(previous => {
        const next = new Map(previous)
        for (const [id, receipt] of previous) {
          if (!id.startsWith(prefix)) continue
          // A queue-changed notice can arrive before the deletion RPC resolves.
          const before = receipts.get(id)?.rowIds
          const rows = receipt.rowIds?.length ? receipt.rowIds : before?.length === 1 ? before : undefined
          if (!rows?.includes(rowId)) continue
          const rowIds = rows.filter(row => row !== rowId)
          if (rowIds.length) next.set(id, {...receipt, rowIds})
          else next.delete(id)
        }
        return next
      })
    },
    reopenSubmitted(ids) {
      setReceipts(previous => {
        const next = new Map(previous)
        for (const id of ids) if (next.get(key(id))?.state === 'submitted') next.delete(key(id))
        return next
      })
    },
    async send(answers) {
      if (unavailable) throw new Error(unavailable)
      const text = encodeCodexQuestionReplies(answers)
      let result: boolean | 'queued'
      if (client.submitCodexInput && sessionId) {
        // A question answer belongs to the current turn even when ordinary follow-ups
        // default to the queue. An independent writer can only consume queued input.
        const control = composer.writeControl
        const steer = control?.turnId && (control.canSteer || control.canTakeOver) &&
          client.hostRuntimeCapabilities?.()?.codexQueueManagement === 'supported'
        const disposition = await client.submitCodexInput(sessionId, text, [], steer ? 'steer' : undefined)
        result = disposition === 'queued' ? 'queued' : true
      } else if (composer.onSteer) {
        result = await composer.onSteer(text)
      } else if (external && composer.onQueueExternal) {
        await composer.onQueueExternal(text)
        result = 'queued'
      } else {
        result = await composer.onSend(text)
      }
      if (!result) throw new Error('回答未获确认，请核对原会话记录后重试。')
      const receipt = result === 'queued' ? 'queued' : 'submitted'
      if (receipt === 'queued') setRevision(++generation.current)
      setReceipts(previous => {
        const next = new Map(previous)
        for (const answer of answers) {
          // Older Hosts return the first 512 characters without question IDs. Only
          // match our own exact preview when it still includes this question's ID.
          const preview = text.slice(0, 512)
          const legacyPreview = receipt === 'queued' && text.length > 512 &&
            preview.includes('"questionItemId":' + JSON.stringify(answer.id) + ',"question":') ? preview : undefined
          next.set(key(answer.id), {state: receipt, legacyPreview})
        }
        return next
      })
    },
  }
}

export function CodexAsyncQuestions({ questions }: { questions: Questions }) {
  const context = useContext(AsyncQuestionContext)!
  const [values, setValues] = useState(() => new Map<string, string>())
  const [collapsed, setCollapsed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const sending = useRef(false)
  const write = (id: string, value: string) => setValues(previous => new Map(previous).set(id, value))
  const pending = questions.filter(q => !context.answered.has(q.id) && !context.receipt(q.id))
  const submitted = questions.filter(q => !context.answered.has(q.id) && context.receipt(q.id) === 'submitted')
  const reopen = submitted.length > 0 && <button type="button" className="btn-ghost" disabled={busy || !!context.unavailable}
    onClick={() => context.reopenSubmitted(submitted.map(q => q.id))}>核对原会话后重新填写</button>
  const entries = pending.map(({ id, title }) => ({ id, title, answer: values.get(id)?.trim() ?? '' })).filter(q => q.answer)
  async function submit() {
    if (sending.current || !entries.length || context.unavailable) return
    sending.current = true
    setBusy(true)
    setError('')
    try { await context.send(entries) }
    catch (cause) { setError(cause instanceof Error ? cause.message : '发送失败，请重试。') }
    finally { sending.current = false; setBusy(false) }
  }
  if (!pending.length) return <div className="codex-question-summary">
    {questions.map(q => <p key={q.id}>{q.title}</p>)}
    <small role="status">{questions.every(q => context.answered.has(q.id)) ? 'Codex 已收到回答'
      : questions.some(q => !context.answered.has(q.id) && context.receipt(q.id) === 'queued')
        ? '回答已排队，等待原 Codex 窗口接收' : '回答已提交，等待 Codex 确认'}</small>
    {reopen}
  </div>
  if (collapsed) return <button className="btn-ghost" type="button" onClick={() => setCollapsed(false)}>展开 Codex 提问</button>
  return <form className="codex-questions codex-async-questions" aria-label="Codex 异步提问"
    onSubmit={event => { event.preventDefault(); void submit() }}>
    {pending.map(q => <fieldset key={q.id} disabled={busy}>
      <legend>{q.title}</legend>
      {context.legacyAnswers.has(q.id) && <div>
        <small>旧版回答尚未获 Codex 确认</small>
        <p style={{ whiteSpace: 'pre-wrap' }}>{context.legacyAnswers.get(q.id)}</p>
        <button type="button" className="btn-ghost" onClick={() => write(q.id, context.legacyAnswers.get(q.id)!)}>填入旧回答</button>
      </div>}
      {q.options.map(option => <label key={option} className="codex-question-choice">
        <input type="radio" name={q.id} checked={values.get(q.id) === option} onChange={() => write(q.id, option)} />
        <span>{option}</span>
      </label>)}
      <textarea aria-label={q.title} rows={2} placeholder={q.options.length ? '也可以输入其他回答…' : '输入回答…'}
        value={q.options.includes(values.get(q.id) ?? '') ? '' : values.get(q.id) ?? ''}
        onChange={event => write(q.id, event.target.value)} />
    </fieldset>)}
    <footer>
      {reopen}
      <button type="button" className="btn-ghost" disabled={busy} onClick={() => setCollapsed(true)}>收起</button>
      <button type="submit" className="btn-primary" disabled={busy || !entries.length || !!context.unavailable}>{busy ? '发送中…' : '发送回答'}</button>
    </footer>
    {context.unavailable && <p role="status">{context.unavailable}</p>}
    {error && <p role="alert">{error}</p>}
  </form>
}
