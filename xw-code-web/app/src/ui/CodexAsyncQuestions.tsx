import { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react'
import { answeredCodexQuestionIds, encodeCodexQuestionReplies } from '../lib/codex-question-reply'
import { parseReplies } from '../lib/codex-question-envelope'
import type { ChatMessage, CodexQueueSnapshot, RemoteClient } from '../lib/types'
import type { ComposerProps } from './Composer'
import './codex-questions.css'

type Questions = NonNullable<ChatMessage['codexAsyncQuestions']>
type Receipt = 'queued' | 'submitted'
type Answer = { id: string; title: string; answer: string }

interface QuestionContext {
  answered: ReadonlySet<string>
  receipt: (id: string) => Receipt | undefined
  receiveQueue: (snapshot: CodexQueueSnapshot | undefined) => void
  unavailable?: string
  send: (answers: Answer[]) => Promise<void>
}

export const AsyncQuestionContext = createContext<QuestionContext | undefined>(undefined)

export function useAsyncQuestions(messages: ChatMessage[], sessionId: string | undefined, composer: ComposerProps, client: RemoteClient): QuestionContext {
  const answered = useMemo(() => answeredCodexQuestionIds(messages), [messages])
  const [receipts, setReceipts] = useState(() => new Map<string, Receipt>())
  const host = client.hostRuntimeCapabilities?.()?.hostDeviceId
  const account = client.getAccount()
  const prefix = JSON.stringify([account?.serverUrl, account?.account, host, sessionId]) + ':'
  const key = (id: string) => prefix + id
  const scope = useMemo(() => ({}), [client, prefix, composer.connected])
  const [queue, setQueue] = useState<{scope: object; ids: Set<string>; failed: boolean}>()
  const generation = useRef(0)
  const [revision, setRevision] = useState(0)
  const receiveQueue = useCallback((snapshot: CodexQueueSnapshot | undefined) => {
    // Ignore a list RPC started before the latest successful submission.
    if (revision !== generation.current) return
    const ids = new Set(snapshot?.items.flatMap(item =>
      item.questionIds ?? parseReplies(item.text)?.map(reply => reply.questionItemId) ?? []))
    setQueue(previous => {
      if (!snapshot && previous?.scope === scope) return previous.failed ? previous : {...previous, failed:true}
      if (previous?.scope === scope && previous.failed === !snapshot && previous.ids.size === ids.size &&
          [...ids].every(id => previous.ids.has(id))) return previous
      return {scope, ids, failed: !snapshot}
    })
    if (snapshot?.supported) setReceipts(previous => {
      let next: Map<string, Receipt> | undefined
      for (const [id, value] of previous) {
        if (value !== 'queued' || !id.startsWith(prefix)) continue
        next ??= new Map(previous)
        next.delete(id)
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
    answered, unavailable, receiveQueue,
    receipt: id => currentQueue?.ids.has(id) ? 'queued' : receipts.get(key(id)),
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
        for (const answer of answers) next.set(key(answer.id), receipt)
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
  </div>
  if (collapsed) return <button className="btn-ghost" type="button" onClick={() => setCollapsed(false)}>展开 Codex 提问</button>
  return <form className="codex-questions codex-async-questions" aria-label="Codex 异步提问"
    onSubmit={event => { event.preventDefault(); void submit() }}>
    {pending.map(q => <fieldset key={q.id} disabled={busy}>
      <legend>{q.title}</legend>
      {q.options.map(option => <label key={option} className="codex-question-choice">
        <input type="radio" name={q.id} checked={values.get(q.id) === option} onChange={() => write(q.id, option)} />
        <span>{option}</span>
      </label>)}
      <textarea aria-label={q.title} rows={2} placeholder={q.options.length ? '也可以输入其他回答…' : '输入回答…'}
        value={q.options.includes(values.get(q.id) ?? '') ? '' : values.get(q.id) ?? ''}
        onChange={event => write(q.id, event.target.value)} />
    </fieldset>)}
    <footer>
      <button type="button" className="btn-ghost" disabled={busy} onClick={() => setCollapsed(true)}>收起</button>
      <button type="submit" className="btn-primary" disabled={busy || !entries.length || !!context.unavailable}>{busy ? '发送中…' : '发送回答'}</button>
    </footer>
    {context.unavailable && <p role="status">{context.unavailable}</p>}
    {error && <p role="alert">{error}</p>}
  </form>
}
