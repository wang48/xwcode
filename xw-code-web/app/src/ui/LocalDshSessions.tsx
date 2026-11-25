import { useEffect, useRef, useState } from 'react'
import { Markdown } from './markdown'
import { BrandMark, IconSend } from './icons'

interface Session { id: string; session: string; workspace: string; updated: number }
interface Transcript { sessionId?: string; version: string; completedTurns: number; title: string; messages: { role: string; text: string }[] }
export interface LocalHistoryBridge {
  listDshHistory(): Promise<Session[]>
  readDshHistory(id: string): Promise<Transcript>
  readDshHistory(id: string, previousVersion: string): Promise<Transcript | null>
  sendDshMessage(id: string, text: string): Promise<void>
  openSettingsMenu(): Promise<void>
}

export function LocalDshSessions({ bridge }: { bridge: LocalHistoryBridge }) {
  const [sessions, setSessions] = useState<Session[]>([])
  const [id, select] = useState('')
  const [transcript, setTranscript] = useState<Transcript>()
  const [error, setError] = useState('')
  const [draft, setDraft] = useState('')
  const [pending, setPending] = useState('')
  const [waiting, setWaiting] = useState(false)
  const [revision, refresh] = useState(0)
  const bottom = useRef<HTMLDivElement>(null)
  useEffect(() => { bottom.current?.scrollIntoView({ block: 'end' }) }, [transcript, pending])
  const [loaded, setLoaded] = useState(false)
  useEffect(() => {
    let active = true
    bridge.listDshHistory().then(items => {
      if (active) { setSessions(items); select(current => items.some(item => item.id === current) ? current : items[0]?.id ?? ''); setLoaded(true) }
    }).catch(reason => { if (active) setError(String(reason)) })
    return () => { active = false }
  }, [bridge, revision])
  useEffect(() => {
    if (!id) return
    let active = true
    setTranscript(undefined)
    setError('')
    bridge.readDshHistory(id).then(value => { if (active) setTranscript(value) })
      .catch(reason => { if (active) setError(String(reason)) })
    return () => { active = false }
  }, [bridge, id, revision])
  useEffect(() => {
    if (!waiting || !id || !transcript) return
    let active = true
    let timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      try {
        const next = await bridge.readDshHistory(id, transcript.version)
        if (!active) return
        if (next) {
          setTranscript(next)
          if (next.completedTurns > transcript.completedTurns) setWaiting(false)
        }
      } catch (reason) {
        if (active) setError(String(reason))
      }
      if (active) timer = setTimeout(() => void poll(), 1500)
    }
    void poll()
    return () => { active = false; clearTimeout(timer) }
  }, [bridge, id, waiting, transcript])
  async function send() {
    if (!id || pending || !draft.trim()) return
    const text = draft.trim()
    setPending(text)
    setDraft('')
    setError('')
    try {
      await bridge.sendDshMessage(id, text)
      setWaiting(true)
    } catch (reason) {
      setError(String(reason))
      setDraft(text)
    } finally {
      setPending('')
    }
  }

  return <main className="local-chat">
    <header><BrandMark size={26}/><strong>XW Code</strong><button className="link-btn" onClick={() => void bridge.openSettingsMenu()}>设置</button></header>
    <aside><h2>本机 DSH 会话</h2><nav aria-label="会话列表">{sessions.map(item =>
      <button key={item.id} aria-pressed={item.id === id} disabled={!!pending} title={item.session}
        onClick={() => { if (item.id !== id) { setDraft(''); setWaiting(false); setTranscript(undefined); select(item.id) } }}>
        <strong>{item.id === id && transcript?.title !== item.session && transcript?.title || item.workspace}</strong>
        <small>{new Date(item.updated).toLocaleString()} · {item.session.slice(-8)}</small>
      </button>)}</nav></aside>
    <section className="local-thread">
      <article aria-label="会话消息">
        {transcript && <h1>{transcript.title}</h1>}
        {transcript && !transcript.messages.length && !pending && <p>这个会话还没有文本消息。</p>}
        {transcript?.messages.map((message, index) =>
          <section key={index} className="local-message" data-user={message.role === '用户'}>
            <strong>{message.role}</strong><Markdown text={message.text}/>
          </section>)}
        {pending && <section className="local-message" data-user="true"><strong>用户</strong><Markdown text={pending}/><small role="status">等待 DSH 回复…</small></section>}
        {waiting && <small role="status">消息已提交，正在同步原会话…</small>}
        {!transcript && !error && <p>{loaded && !id ? '当前用户没有本机 DSH 会话。' : '正在读取会话…'}</p>}
        {error && <p role="alert">{error} <button type="button" onClick={() => refresh(n => n + 1)}>重新读取</button></p>}
        <div ref={bottom}/>
      </article>
      <form onSubmit={event => { event.preventDefault(); void send() }}>
        <textarea aria-label="消息" placeholder="继续这段对话…" value={draft} maxLength={100000}
          disabled={!transcript?.sessionId || !!pending} onChange={event => setDraft(event.target.value)}
          onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send() } }}/>
        <button className="btn-primary" aria-label="发送消息" disabled={!transcript?.sessionId || !!pending || !draft.trim()}><IconSend size={17}/></button>
      </form>
    </section>
  </main>
}
