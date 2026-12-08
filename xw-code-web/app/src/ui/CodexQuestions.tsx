import { useCallback, useRef, useState, useSyncExternalStore } from 'react'
import type { CodexQuestionRequest, RemoteClient } from '../lib/types'
import './codex-questions.css'

export function CodexQuestions({ client, sessionId }: { client: RemoteClient; sessionId: string }) {
  const subscribe = useCallback((changed: () => void) => client.onEvent(event => {
    if (event.type === 'state' || (event.type === 'session/questionChanged' && event.sessionId === sessionId)) changed()
  }), [client, sessionId])
  const request = useSyncExternalStore(subscribe, () => client.codexQuestion?.(sessionId))
  if (!request) return null
  return <QuestionForm key={request.handle} request={request} client={client} sessionId={sessionId} />
}

function QuestionForm({ request, client, sessionId }: { request: CodexQuestionRequest; client: RemoteClient; sessionId: string }) {
  const [values, setValues] = useState(() => new Map<string, string>())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const sending = useRef(false)
  const write = (id: string, value: string) => setValues(previous => new Map(previous).set(id, value))
  async function submit(skip: boolean) {
    if (sending.current || !request.canAnswer || !client.answerCodexQuestion) return
    if (!skip && !request.questions.every(q => values.get(q.id)?.trim())) return
    sending.current = true
    setBusy(true)
    setError('')
    try {
      await client.answerCodexQuestion(sessionId, request.handle, request.questions.map(q => ({
        id: q.id, value: skip ? '' : values.get(q.id) || '',
      })))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '回答发送失败，请重试。')
    } finally {
      sending.current = false
      setBusy(false)
    }
  }
  return <form className="codex-questions" aria-label="Codex 提问" onSubmit={event => {
    event.preventDefault()
    void submit(false)
  }}>
    {request.questions.map(q => <fieldset key={q.id} disabled={!request.canAnswer || busy}>
      <legend>{q.header && <small>{q.header}</small>}{q.question}</legend>
      {q.options?.map(option => <label className="codex-question-choice" key={option.label}>
        <input type="radio" name={q.id} checked={values.get(q.id) === option.label} onChange={() => write(q.id, option.label)} />
        <span>{option.label}{option.description && <small>{option.description}</small>}</span>
      </label>)}
      {(!q.options?.length || q.isOther) && <input aria-label={q.question} placeholder={q.options?.length ? '其他回答…' : '输入回答…'}
        type={q.isSecret ? 'password' : 'text'} autoComplete="off" maxLength={16384}
        value={q.options?.some(o => o.label === values.get(q.id)) ? '' : values.get(q.id) ?? ''}
        onChange={event => write(q.id, event.target.value)} />}
    </fieldset>)}
    {request.canAnswer ? <footer>
      <button className="btn-ghost" type="button" disabled={busy} onClick={() => void submit(true)}>跳过</button>
      <button className="btn-primary" type="submit" disabled={busy || !request.questions.every(q => values.get(q.id)?.trim())}>
        {busy ? '发送中…' : '发送回答'}
      </button>
    </footer> : <p role="status">请在拥有输入权的窗口回答，或接管本轮输入。</p>}
    {error && <p role="alert">{error}</p>}
  </form>
}
