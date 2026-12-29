import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from 'react'
import { PROMPT_IMAGE_TYPES, type PromptImage } from '../lib/types'
import type { CodexObservedState } from '@dsh-remote/client-core'
import { draftImagePreview, type PromptDraft } from './prompt-draft'
import { createPortal, flushSync } from 'react-dom'
import type {
  ChatMessage,
  CodexFollowUpBehavior,
  CodexWriteControl,
  CodexWriteControlResult,
  ContextBreakdown,
  ModelGroup,
  ModelOption,
  ModelSelection,
  PromptOptions,
  RemoteClient,
  RemoteUsage,
  SessionModels,
} from '../lib/types.js'
import { errorMessage } from './errors'
import { SessionWriteNotice } from './SessionWriteNotice'
import type { ClaudeAccess } from './ClaudeAccessNotice'
import './agent-availability.css'
import './composer-menu.css'
import { CodexQueue } from './CodexQueue'
import { AttachmentPreview } from './file-preview'
import { buildComposerStats, formatTokens } from './usage.js'
import type { ComposerStats, ContextStatsDetail, UsageDetailRow } from './usage.js'
import {
  IconAlertCircle,
  IconChevronDown,
  IconChevronRight,
  IconCpu,
  IconDownload,
  IconGauge,
  IconDatabase,
  IconList,
  IconMessageSquare,
  IconPaperclip,
  IconPlus,
  IconRefresh,
  IconSend,
  IconShield,
  IconSparkle,
  IconStop,
  IconX,
} from './icons'

export interface ComposerProps {
  draft: PromptDraft
  /** Transport is connected. */
  connected: boolean
  /** A session is selected and can receive prompts. */
  hasSession: boolean
  canSend: boolean
  disabledReason?: string
  /** Non-Harness agent sessions are read-only history in M2. */
  readOnly?: boolean
  readOnlyReason?: string
  claudeAccess?: ClaudeAccess
  running: boolean
  automaticInput?: boolean
  observingTurn?: boolean
  observedState?: CodexObservedState
  blockedInput?: 'acquire' | 'retry'
  notice?: string
  error?: string
  placeholder?: string
  /** A selection event alone cannot prove that a provider is unavailable. */
  models: (SessionModels & { selectionOnly?: boolean }) | undefined
  modelsLoading: boolean
  modelsError?: string
  onReloadModels: () => void
  backend: string
  permission: string
  onForkLockedSession?: () => Promise<void>
  onHandoffHarness?: () => void
  writeControl?: CodexWriteControl
  onControlSession?: (action: 'acquire' | 'release' | 'takeover', expectedTurnId?: string, signal?: AbortSignal) => Promise<CodexWriteControlResult>
  onSteer?: (text: string, images?: PromptImage[]) => Promise<boolean>
  onQueueExternal?: (text: string, images?: PromptImage[]) => Promise<void>
  onSend: (text: string, images?: PromptImage[], followUpBehavior?: CodexFollowUpBehavior,
    options?: PromptOptions & { onWriterCancelled?: () => void }) => Promise<boolean | 'queued'>
  onCancel: () => Promise<void>
  onSelectModel?: (selection: ModelSelection) => Promise<void>
  onSelectPermission: (preset: string) => Promise<void>
  onNewSession: () => Promise<void>
  canCreateSession: boolean
  newSessionBusy: boolean
  /** Host slash command (e.g. /plan, /compact); resolves with a toast text. */
  onExecuteCommand: (command: string) => Promise<string>
  /** Client-side Markdown export of the current session. */
  onDownloadLogs: () => Promise<string>
  /** Current conversation stats (real user turns + tool steps). */
  turnCount: number
  stepCount: number
  /** Host-reported footer usage (tokens/cache/context/speed). */
  usage: RemoteUsage | undefined
  /** Narrow layouts place the usage control in the scrollable conversation. */
  mobileUsageAnchor?: HTMLSpanElement | null
  /** Transport used for lazy context-breakdown requests. */
  client: RemoteClient
  sessionId: string | undefined
  /** Current loaded conversation messages (used for a local context estimate). */
  messages: ChatMessage[]
}

type Menu = 'plus' | 'models' | 'permissions' | 'input-control' | null

function focusMenuItem(panel: HTMLElement, key = 'open'): void {
  const options = Array.from(panel.querySelectorAll<HTMLButtonElement>('.pop-item:enabled, .pop-error button:enabled'))
  const index = options.findIndex(item => item === document.activeElement)
  // Speed, effort and model can each have a checked radio. Start at the
  // actual model so a keyboard user can change it in one step.
  const selected = options.find(item => item.matches('[data-model-id].active, [data-preset].active'))
  const item = key === 'Home' ? options[0]
    : key === 'End' ? options.at(-1)
    : index < 0 ? selected ?? options[0]
    : options[(index + (key === 'ArrowUp' ? -1 : 1) + options.length) % options.length]
  if (!item) {
    panel.querySelector<HTMLButtonElement>('.pop-head button')?.focus({ preventScroll: true })
    return
  }
  item.focus({ preventScroll: true })
  // Scroll only the picker. scrollIntoView can also move the conversation or
  // the page while the on-screen keyboard is settling.
  const list = item.closest('.pop-scroll') ?? panel
  const bottom = item.offsetTop + item.offsetHeight
  if (item.offsetTop < list.scrollTop) list.scrollTop = item.offsetTop
  else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight
}

type StatsPanelKind = 'session' | 'token' | 'context'
const CONTEXT_RING_RADIUS = 5.5
const CONTEXT_RING_CIRCUMFERENCE = 2 * Math.PI * CONTEXT_RING_RADIUS
interface ResolvedContextDetail extends ContextStatsDetail {
  loading?: boolean
  unavailable?: boolean
}

interface ToastState {
  kind: 'success' | 'error'
  text: string
}

interface PermissionOption {
  id: string
  label: string
  description: string
}

const PERMISSION_OPTIONS: PermissionOption[] = [
  { id: 'read-only', label: '只读', description: '只读取文件，不执行写入或命令' },
  { id: 'workspace-write', label: '工作区写入', description: '允许修改当前工作区内的文件' },
  { id: 'danger-full-access', label: '完全访问', description: '允许执行任意命令（谨慎使用）' },
]
const AUTO_REVIEW = { id: 'auto-review', label: '帮我批准', description: '在工作区内运行，由 Codex 审核需要批准的操作' }

const MAX_HEIGHT = 200
const TOAST_MS = 5000

function tierName(tier: {name: string}): string {
  return tier.name.toLowerCase() === 'fast' ? '快速' : tier.name
}

function tierDescription(description?: string): string | undefined {
  const speed = description?.match(/^(\d+(?:\.\d+)?)x speed(, increased usage)?$/i)
  return speed ? speed[1] + '× 速度' + (speed[2] ? '，用量较高' : '') : description
}

function modelLabelOf(models: SessionModels | undefined): { name: string; detail?: string; description?: string } {
  if (!models?.current.model) return { name: '模型' }
  const current = models.current
  const group = models.groups.find(group => group.id === current.provider)
  const option = group?.models.find(option => option.id === current.model)
  const tier = option?.serviceTiers?.find(tier => tier.id === current.serviceTier)
  const name = (option?.name || current.model) + (tier ? ' · ' + tierName(tier) : '')
  const reasoning = option?.reasoning
  if (current.reasoningEffort) {
    const effort = reasoning?.efforts.find(effort => effort.id === current.reasoningEffort)
    const detail = effort?.name || current.reasoningEffort
    return { name, detail, description: `推理强度：${detail}` }
  }
  if (reasoning?.defaultEffort) {
    const effort = reasoning.efforts.find(effort => effort.id === reasoning.defaultEffort)
    return { name, detail: 'Default', description: `默认推理强度：${effort?.name || reasoning.defaultEffort}` }
  }
  if (models.usesDefault) return { name, detail: 'Default', description: '沿用 DSH 默认模型' }
  return { name }
}

interface CommandRowProps {
  icon: ReactNode
  title: string
  code?: string
  description: string
  testId: string
  disabled?: boolean
  busy?: boolean
  chevron?: boolean
  titleAttr?: string
  onClick: () => void
}

/** One row of the DSH-style command palette: icon, 中文名 + 英文名, muted 描述. */
function CommandRow({
  icon,
  title,
  code,
  description,
  testId,
  disabled = false,
  busy = false,
  chevron = false,
  titleAttr,
  onClick,
}: CommandRowProps) {
  return (
    <button
      type="button"
      className="pop-item"
      data-testid={testId}
      role="menuitem"
      aria-haspopup={chevron ? 'menu' : undefined}
      disabled={disabled || busy}
      title={titleAttr}
      onClick={onClick}
    >
      <span className="pop-icon">{icon}</span>
      <span className="pop-item-body">
        <span className="pop-item-title-row">
          <span className="pop-item-title">{title}</span>
          {code !== undefined ? <span className="pop-cmd">{code}</span> : null}
        </span>
        <span className="pop-item-sub">{description}</span>
      </span>
      {busy ? <span className="spinner" aria-hidden="true" /> : null}
      {chevron ? <IconChevronRight size={14} className="pop-chevron" /> : null}
    </button>
  )
}

export function Composer({
  draft,
  connected,
  hasSession,
  canSend,
  disabledReason,
  readOnly = false,
  readOnlyReason,
  running,
  automaticInput = false,
  observingTurn = false,
  observedState,
  blockedInput,
  notice,
  error,
  placeholder = '发消息或创建任务…',
  models,
  modelsLoading,
  modelsError,
  onReloadModels,
  backend,
  permission,
  onForkLockedSession,
  onHandoffHarness,
  writeControl,
  onControlSession,
  onSend,
  onSteer,
  onQueueExternal,
  onCancel,
  onSelectModel,
  onSelectPermission,
  onNewSession,
  canCreateSession,
  newSessionBusy,
  onExecuteCommand,
  onDownloadLogs,
  turnCount,
  stepCount,
  usage,
  mobileUsageAnchor,
  client,
  sessionId,
  messages,
}: ComposerProps) {
  const { text: value, images, reading, sending, imageError } = useSyncExternalStore(draft.subscribe, draft.snapshot)
  const setValue = (text: string) => draft.update({ text })
  const imageInput = useRef<HTMLInputElement>(null)
  const canAttach = !readOnly && (hasSession ? backend === 'codex' || backend === 'harness' : canSend)
  const [menu, setMenu] = useState<Menu>(null)
  const [statsAtMenuOpen, setStatsAtMenuOpen] = useState<ComposerStats>()
  const menuTrigger = useRef<HTMLButtonElement | null>(null)
  const modelTrigger = useRef<HTMLButtonElement>(null)
  const modelStatusId = useId()
  const keyboardMenu = useRef(false)
  const [directMenu, setDirectMenu] = useState(false)
  const [busy, setBusy] = useState(false)
  const [stopping, setStopping] = useState(false)
  const harnessRequest = useRef<{ controller: AbortController; afterCancel?: () => void } | null>(null)
  const [writerWait, setWriterWait] = useState<'waiting' | 'confirming'>()
  const waitingForWriter = writerWait !== undefined
  const cancelWriterWait = useCallback(() => {
    const request = harnessRequest.current
    if (!request) return
    request.afterCancel = undefined
    request.controller.abort()
  }, [])
  useEffect(() => {
    if (backend !== 'harness') return
    const onVisibility = () => { if (document.hidden) cancelWriterWait() }
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('pagehide', cancelWriterWait)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('pagehide', cancelWriterWait)
      cancelWriterWait()
    }
  }, [backend, sessionId, connected, cancelWriterWait])
  const [actionError, setActionError] = useState<string | undefined>(undefined)
  const [toast, setToast] = useState<ToastState | null>(null)
  const [queueReceipt, setQueueReceipt] = useState(0)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const formRef = useRef<HTMLFormElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const statsRowRef = useRef<HTMLDivElement>(null)
  const statsPopoverRef = useRef<HTMLDivElement>(null)
  const statsPopoverId = useId()
  const mobileUsageButton = useRef<HTMLButtonElement>(null)
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [detailKind, setDetailKind] = useState<StatsPanelKind | null>(null)
  const [detailPosition, setDetailPosition] = useState<{
    left: number
    top?: number
    anchoredAbove?: boolean
    maxHeight?: number
    width: number
    placement: 'top' | 'bottom'
  }>({ left: 0, top: 0, width: 0, placement: 'top' })
  const [popoverOpen, setPopoverOpen] = useState(false)
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [contextBreakdown, setContextBreakdown] = useState<ContextBreakdown | undefined>(undefined)
  const [contextBreakdownState, setContextBreakdownState] = useState<
    'idle' | 'loading' | 'ready' | 'unavailable'
  >('idle')

  const resize = useCallback(() => {
    const element = textareaRef.current
    if (element === null) return
    element.style.height = 'auto'
    element.style.height = `${Math.min(element.scrollHeight, MAX_HEIGHT)}px`
  }, [])

  useLayoutEffect(() => {
    resize()
  }, [resize, value])

  // Wrapping also changes when the sidebar, viewport or attachment strip
  // changes width. Ignore height changes made by resize() itself.
  useLayoutEffect(() => {
    const element = textareaRef.current
    if (!element) return
    let width = element.offsetWidth
    let frame = 0
    const observer = new ResizeObserver(() => {
      if (element.offsetWidth === width) return
      width = element.offsetWidth
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(resize)
    })
    observer.observe(element, { box: 'border-box' })
    return () => {
      observer.disconnect()
      cancelAnimationFrame(frame)
    }
  }, [resize])

  useLayoutEffect(() => {
    const panel = menuRef.current
    const form = formRef.current
    const area = form?.closest('.chat-area')
    const dock = form?.parentElement
    const toolbar = form?.querySelector('.composer-bar')
    if (!panel || !form || !area || !dock || !toolbar) return

    const viewport = window.visualViewport
    const place = () => {
      const canvas = area.getBoundingClientRect()
      const card = form.getBoundingClientRect()
      // The shell already follows the keyboard. Use its rendered chat bounds
      // even if WebKit hasn't updated visualViewport since dismissing the IME.
      const top = canvas.top + 8
      const bottom = canvas.bottom - 8
      const aboveCard = card.top - 10
      // A tall draft can fill the chat. In that case cover part of the draft
      // so the picker still exposes its heading and at least two choices.
      const minimum = Math.min(160, Math.max(0, bottom - top))
      const anchor = aboveCard - top >= minimum ? aboveCard : toolbar.getBoundingClientRect().top - 6
      const menuBottom = Math.min(bottom, Math.max(top + minimum, anchor))
      panel.style.bottom = (card.bottom - form.clientTop - menuBottom) + 'px'
      panel.style.maxHeight = Math.max(1, Math.min(620, menuBottom - top)) + 'px'
    }
    place()
    const observer = new ResizeObserver(place)
    observer.observe(area)
    observer.observe(form)
    observer.observe(dock)
    viewport?.addEventListener('resize', place)
    viewport?.addEventListener('scroll', place)
    window.addEventListener('resize', place)
    return () => {
      observer.disconnect()
      viewport?.removeEventListener('resize', place)
      viewport?.removeEventListener('scroll', place)
      window.removeEventListener('resize', place)
    }
  }, [menu])

  // Cleanup the toast timer on unmount.
  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) clearTimeout(toastTimerRef.current)
    }
  }, [])

  const waitingForCatalog = menu === 'models' && modelsLoading
  useLayoutEffect(() => {
    if (keyboardMenu.current && menuRef.current) focusMenuItem(menuRef.current)
  }, [menu, waitingForCatalog])

  const closeMenu = useCallback(() => {
    setMenu(null)
    setActionError(undefined)
  }, [])

  const dismissMenu = useCallback(() => {
    closeMenu()
    const trigger = menuTrigger.current
    if (trigger) (trigger.isConnected && !trigger.disabled ? trigger : modelTrigger.current)?.focus({ preventScroll: true })
  }, [closeMenu])

  useEffect(() => {
    if (menu === null) return
    const handleOutside = (event: Event): void => {
      const target = event.target
      if (!(target instanceof Element) || menuRef.current?.contains(target)) return
      // A draft can be edited while waiting for input control, or carried
      // into a branch. Keep those actions available during editing.
      if (formRef.current?.contains(target) && (menu === 'input-control' || target.closest('[aria-haspopup="menu"]'))) return
      closeMenu()
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.isComposing || event.keyCode === 229 || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return
      if (event.key === 'Escape') return dismissMenu()
      const panel = menuRef.current
      if (!panel || menu === 'input-control' || !(event.target instanceof Element)) return
      if (!panel.contains(event.target) && event.target !== menuTrigger.current) return
      if (event.key === 'Tab') return dismissMenu()
      if (event.key === 'ArrowLeft') return panel.querySelector<HTMLButtonElement>('.pop-back')?.click()
      if (event.key === 'ArrowRight') return panel.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]:focus')?.click()
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
      event.preventDefault()
      keyboardMenu.current = true
      focusMenuItem(panel, event.key)
    }
    document.addEventListener('pointerdown', handleOutside)
    document.addEventListener('focusin', handleOutside)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('pointerdown', handleOutside)
      document.removeEventListener('focusin', handleOutside)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [menu, closeMenu, dismissMenu])

  const showToast = useCallback((kind: ToastState['kind'], text: string) => {
    setToast({ kind, text })
    if (toastTimerRef.current !== null) clearTimeout(toastTimerRef.current)
    toastTimerRef.current = setTimeout(() => setToast(null), TOAST_MS)
  }, [])

  const refreshQueue = useCallback(() => {
    setToast(null)
    setQueueReceipt(previous => previous + 1)
  }, [])

  const handleNewSession = useCallback(async (): Promise<void> => {
    if (busy || newSessionBusy || !connected) return
    setBusy(true)
    setActionError(undefined)
    try {
      await onNewSession()
      closeMenu()
    } catch (cause) {
      setActionError(errorMessage(cause, '新建会话失败'))
    } finally {
      setBusy(false)
    }
  }, [busy, newSessionBusy, connected, onNewSession, closeMenu])

  const startingSession = !hasSession && connected
  const chooseDestination = '选择智能体和目录'
  const harnessQueue = backend === 'harness'
  const unavailableHarnessModel = harnessQueue && models?.routable === false && !models.selectionOnly
    ? models.current : undefined
  const goalDraft = hasSession && (backend === 'codex' || harnessQueue) && /^\/goal(?:\s|$)/.test(value.trimStart())
  const modelBlocked = !!unavailableHarnessModel && !goalDraft
  const canSubmit = canSend && !busy && !modelBlocked && (startingSession
    ? !newSessionBusy && Boolean(value.trim() || images.length)
    : goalDraft || automaticInput || (blockedInput !== 'acquire' && (!running || harnessQueue || !!onSteer)))
  const followUpDraft = !modelBlocked && Boolean((goalDraft || automaticInput || harnessQueue || onSteer) && (value.trim() || images.length))
  const stopUnavailable = observingTurn && !(writeControl?.canTakeOver && writeControl.turnId)
  const stopReason = writeControl?.canQueue
    ? '此轮由独立的 Codex 窗口运行，请在该窗口停止。'
    : '当前主机尚未确认此轮可以停止。'
  const alternateKey = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl'
  const supportsQueue = client.hostRuntimeCapabilities?.()?.codexQueueManagement === 'supported'
  const canQueueDraft = !goalDraft && automaticInput && running && supportsQueue
    && canSubmit && !sending && !reading && Boolean(value.trim() || images.length)
  const submit = useCallback(async (behavior?: CodexFollowUpBehavior) => {
    const current = draft.snapshot()
    const text = current.text.trim()
    if (!canSubmit || current.reading || current.sending || (!text && !current.images.length)) return
    if (!hasSession) {
      await handleNewSession()
      return
    }
    setMenu(null)
    // Restore the send button's focus now. A delayed receipt must not interrupt
    // typing in search, a question, or another session.
    if (!window.matchMedia('(pointer: coarse)').matches) textareaRef.current?.focus({ preventScroll: true })
    draft.update({ sending: true })
    const request = harnessQueue ? { controller: new AbortController() } : null
    harnessRequest.current = request
    const unsubscribe = request && draft.subscribe(() => {
      const latest = draft.snapshot()
      if (latest.text !== current.text || latest.images !== current.images || latest.reading) cancelWriterWait()
    })
    let writerCancelled = false
    try {
      const attachments = current.images.length ? current.images : undefined
      if ((backend === 'codex' || harnessQueue) && /^\/goal(?:\s|$)/.test(text)) {
        if (attachments) {
          showToast('error', '目标只支持文字，请先移除附件。')
          return
        }
        try {
          showToast('success', await onExecuteCommand(text))
          if (draft.snapshot().text === current.text) draft.update({ text: '' })
        } catch (cause) {
          showToast('error', errorMessage(cause, '设置或读取会话目标失败。'))
        }
        return
      }
      const receipt = !automaticInput && running && onSteer
        ? await onSteer(text, attachments) : await onSend(text, attachments, behavior, request ? {
          signal: request.controller.signal,
          onWriterCancelled: () => { writerCancelled = true },
          onWriterWait: () => {
            if (request.controller.signal.aborted) return
            setWriterWait('waiting')
            request.controller.signal.addEventListener('abort', () => setWriterWait('confirming'), { once: true })
          },
        } : undefined)
      if (!receipt) return
      if (receipt === 'queued') refreshQueue()
      draft.update({
        text: draft.snapshot().text === current.text ? '' : draft.snapshot().text,
        images: draft.snapshot().images.filter(image => !current.images.includes(image)),
        imageError: '',
      })
    } finally {
      unsubscribe?.()
      let next: (() => void) | undefined
      if (request && harnessRequest.current === request) {
        if (writerCancelled && !document.hidden) next = harnessRequest.current.afterCancel
        harnessRequest.current = null
        setWriterWait(undefined)
      }
      draft.update({ sending: false })
      next?.()
    }
  }, [automaticInput, backend, canSubmit, cancelWriterWait, hasSession, handleNewSession, harnessQueue, onExecuteCommand, onSend, onSteer, running, draft, refreshQueue, showToast])

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>): void => {
    if (!connected) return
    if (event.key !== 'Enter' || event.shiftKey || event.altKey) return
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
    event.preventDefault()
    if (!goalDraft && running && automaticInput && (alternateKey === '⌘' ? event.metaKey : event.ctrlKey)) {
      if (canQueueDraft) void submit('alternate')
      else if (!supportsQueue && (value.trim() || images.length)) setActionError('当前主机不支持临时切换排队和引导。')
      return
    }
    void submit()
  }

  const openMenuWithArrows = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
    if (event.currentTarget.getAttribute('aria-expanded') === 'true') return
    event.preventDefault()
    event.currentTarget.click()
  }

  const toggleMenu = (next: Menu, event: ReactMouseEvent<HTMLButtonElement>): void => {
    if (window.matchMedia('(pointer: coarse)').matches) textareaRef.current?.blur()
    // A late usage snapshot can move the footer and the menu anchored above it.
    if (menu === null) setStatsAtMenuOpen(stats)
    menuTrigger.current = event.currentTarget
    keyboardMenu.current = event.detail === 0
    setDirectMenu(next !== 'plus')
    setActionError(undefined)
    setMenu(current => (current === next ? null : next))
  }

  function openModels(event?: ReactMouseEvent<HTMLButtonElement>) {
    if (menu !== 'models' && backend === 'codex' && models?.refreshAfter !== undefined &&
        Date.now() >= models.refreshAfter && !modelsLoading) onReloadModels()
    if (event) toggleMenu('models', event)
    else setMenu('models')
  }

  const pickerHeading = (title: string) => (
    <div className="pop-head">
      {directMenu ? <span className="pop-head-spacer" /> :
        <button type="button" className="icon-btn pop-back" aria-label="返回" onClick={() => setMenu('plus')}>
          <IconChevronRight size={16} style={{ transform: 'rotate(180deg)' }} />
        </button>}
      <span className="pop-title" role="status">{busy ? '正在切换…' : title}</span>
      {directMenu ?
        <button type="button" className="icon-btn pop-close" aria-label="关闭" onClick={dismissMenu}>
          <IconX size={16} />
        </button> : <span className="pop-head-spacer" />}
    </div>
  )

  /** A goal applies to the entire draft even when the caret is inside it. */
  const insertCommand = (command: string): void => {
    const textarea = textareaRef.current
    const start = textarea?.selectionStart ?? value.length
    const end = textarea?.selectionEnd ?? value.length
    let next = `${value.slice(0, start)}${command}${value.slice(end)}`
    let caret = start + command.length
    if (command === '/goal ') {
      next = /^\/goal\s/.test(value.trimStart()) ? value : command + (value.trim() === '/goal' ? '' : value)
      caret = next.length
    }
    flushSync(() => {
      setValue(next)
      closeMenu()
    })
    // Keep focus inside the originating tap on iOS. Moving the caret on the
    // next frame can insert new keystrokes in the middle of the objective.
    textarea?.focus()
    textarea?.setSelectionRange(caret, caret)
    resize()
  }

  const runHostCommand = async (command: string): Promise<void> => {
    if (busy || !hasSession) return
    const panel = menuRef.current
    setBusy(true)
    setActionError(undefined)
    try {
      const text = await onExecuteCommand(command)
      showToast('success', text)
      if (panel && panel === menuRef.current) dismissMenu()
    } catch (cause) {
      showToast('error', errorMessage(cause, `${command} 执行失败`))
    } finally {
      setBusy(false)
    }
  }

  const handleDownloadLogs = async (): Promise<void> => {
    if (busy || !hasSession) return
    const panel = menuRef.current
    setBusy(true)
    setActionError(undefined)
    try {
      const text = await onDownloadLogs()
      showToast('success', text)
      if (panel && panel === menuRef.current) dismissMenu()
    } catch (cause) {
      showToast('error', errorMessage(cause, '导出会话日志失败'))
    } finally {
      setBusy(false)
    }
  }

  const applySelection = async (save: () => Promise<void>, fallback: string): Promise<void> => {
    if (busy || !hasSession) return
    const panel = menuRef.current
    setBusy(true)
    setActionError(undefined)
    try {
      await save()
      // A slow reply must not close a newer menu or steal focus from a draft.
      if (panel && panel === menuRef.current) dismissMenu()
    } catch (cause) {
      const message = errorMessage(cause, fallback)
      if (panel && panel === menuRef.current) setActionError(message)
      else if (formRef.current) showToast('error', message)
    } finally {
      setBusy(false)
    }
  }

  const handleSelectModel = (group: ModelGroup, option: ModelOption, requestedEffort?: string, requestedTier?: string | null): Promise<void> => {
    if (!onSelectModel) return Promise.resolve()
    const selection: ModelSelection = { provider: group.id, model: option.id }
    const preferred = requestedEffort ?? models?.current.reasoningEffort
    const effort = option.reasoning?.efforts.find(value => value.id === preferred)?.id ?? option.reasoning?.defaultEffort
    if (option.reasoning !== undefined && effort !== undefined) {
      selection.reasoningEffort = effort
    }
    if (backend === 'codex') {
      const tier = requestedTier === undefined ? models?.current.serviceTier : requestedTier
      if (tier !== undefined) selection.serviceTier = option.serviceTiers?.some(value => value.id === tier) ? tier : null
    }
    return applySelection(() => onSelectModel(selection), '切换模型失败')
  }

  const isHarness = backend === 'harness'
  const canConfigure = hasSession && !readOnly
  const canSelectModel = canConfigure && !!onSelectModel
  useEffect(() => { setMenu(null); setActionError(undefined) }, [sessionId, canSelectModel])
  const permissionOptions = isHarness
    ? (models?.permissionOptions ?? []).map(option => {
      const known = PERMISSION_OPTIONS.find(known => known.id === option.id)
      return { id: option.id, label: option.name?.trim() || known?.label || option.id,
        description: option.description?.trim() || known?.description || '' }
    })
    : backend === 'codex' ? [PERMISSION_OPTIONS[1], AUTO_REVIEW, PERMISSION_OPTIONS[2]] : []
  const canSetPermission = canConfigure && permissionOptions.length > 0
  const permissionLabel = permissionOptions.find(option => option.id === permission)?.label
    ?? PERMISSION_OPTIONS.find(option => option.id === permission)?.label ?? (permission === 'custom' ? '自定义' : permission || '权限未知')
  const modelLabel = modelLabelOf(models)
  const showModelStatus = connected && canSelectModel && !!(unavailableHarnessModel || modelsError)
  const hasAlternatives = models?.groups.some(group => group.models.length)
  const hasUnsentDraft = !!(value.trim() || images.length) && !sending
  const unlistedCodexModel = models?.current.provider === 'codex' && models.current.model &&
    !models.groups.some(group => group.id === 'codex' && group.models.some(option => option.id === models.current.model))
  const modelHint = models?.current.model
    ? ['选择模型', modelLabel.name, unavailableHarnessModel ? '当前模型不可用' : modelLabel.description].filter(Boolean).join(' · ')
    : '选择模型'

  const hint = (() => {
    if (!connected) return { text: disabledReason ?? '主机未连接，连接后可继续发送。', warn: false }
    if (error !== undefined && error !== '') return { text: error, warn: true }
    if (actionError !== undefined && !menu) return { text: actionError, warn: true }
    if (!hasSession) return { text: '请选择或新建一个会话', warn: false }
    if (readOnly) {
      return {
        text: readOnlyReason ?? '此会话仅支持查看历史',
        warn: false,
      }
    }
    if (notice) return { text: notice, warn: false }
    if (running && onSteer) return { text: '可以在本轮追加指令', warn: false }
    if (observingTurn) return { text: '会话正在生成回复，本轮结束后可发送草稿。', warn: false }
    if (running) return { text: '正在生成回复，点击右侧按钮可停止', warn: false }
    return { text: 'Enter 发送 · Shift+Enter 换行', warn: false }
  })()

  const popOpen = menu !== null
  const retrySend = !automaticInput && blockedInput === 'retry'
  const hasControlOptions = Boolean(blockedInput || onForkLockedSession || writeControl?.canRelease || writeControl?.canTakeOver || writeControl?.canQueue || onQueueExternal || observingTurn)
  const inlineControl = backend !== 'codex' && hasControlOptions
  const controlMenuAvailable = backend === 'codex' && hasSession && Boolean(onControlSession || onForkLockedSession || onQueueExternal)
  const latestStats = useMemo(() => buildComposerStats(usage, turnCount, stepCount), [usage, turnCount, stepCount])
  const stats = menu && statsAtMenuOpen ? statsAtMenuOpen : latestStats
  const { detail: tokenDetail, sessionDetail, contextDetail } = stats
  const hasStats = hasSession && Boolean(sessionDetail || tokenDetail || contextDetail)
  const usageItems: { testId: string; className: string; text: string; title?: string }[] = []
  if (stats.tokens !== undefined) {
    usageItems.push({
      testId: 'stat-tokens',
      className: 'stat-tokens',
      text: stats.tokens,
      title: stats.tokenTitle ?? '输入侧 token 总数',
    })
  }
  if (stats.cache !== undefined) {
    usageItems.push({
      testId: 'stat-cache',
      className: 'stat-cache',
      text: stats.cache,
      title: stats.tokenTitle ?? '缓存命中率',
    })
  }
  const sessionSummary = <>
    <IconGauge size={14} />
    <span className="composer-stat stat-turns" data-testid="stat-turns" title="对话轮数">{stats.turns} 轮</span>
    <span className="composer-stat stat-steps" data-testid="stat-steps" title="执行步数">{stats.steps} 步</span>
    {stats.tps !== undefined && <span className="composer-stat stat-tps" data-testid="stat-tps" title="输出解码速度">{stats.tps}</span>}
  </>

  // The trigger can move from the status to the reply or desktop footer while open.
  const currentTrigger = useCallback(() => mobileUsageButton.current
    ?? statsRowRef.current?.querySelector<HTMLButtonElement>('button[aria-expanded="true"]'), [])

  const closeDetail = useCallback(() => {
    if (detailKind === null) return
    setPopoverOpen(false)
    if (closeTimerRef.current !== null) clearTimeout(closeTimerRef.current)
    closeTimerRef.current = setTimeout(() => {
      closeTimerRef.current = null
      if (document.activeElement === document.body || statsPopoverRef.current?.contains(document.activeElement)) {
        currentTrigger()?.focus({ preventScroll: true })
      }
      setDetailKind(null)
    }, 120)
  }, [currentTrigger, detailKind])

  const updateDetailPosition = useCallback((anchor?: HTMLElement | null) => {
    const trigger = anchor ?? currentTrigger() ?? statsRowRef.current
    const triggerRect = trigger?.getBoundingClientRect()
    if (triggerRect === undefined) return
    const viewport = window.visualViewport
    const inset = 8
    const visibleLeft = viewport?.offsetLeft ?? 0
    const visibleTop = viewport?.offsetTop ?? 0
    const visibleWidth = viewport?.width ?? window.innerWidth
    const visibleHeight = viewport?.height ?? window.innerHeight
    const form = formRef.current
    const canvas = form?.closest('.chat-area')?.getBoundingClientRect()
    if (form && canvas && window.matchMedia('(max-width: 719px), (pointer: coarse) and (max-height: 540px)').matches) {
      const composer = form.getBoundingClientRect()
      const width = Math.min(400, composer.width, visibleWidth - 2 * inset)
      const centeredLeft = composer.left + (composer.width - width) / 2
      const left = Math.max(visibleLeft + inset, Math.min(centeredLeft, visibleLeft + visibleWidth - width - inset))
      const top = canvas.top + inset
      // If a large draft fills the chat, leave room for at least the header
      // and first rows, with the remaining details independently scrollable.
      const panelBottom = Math.min(canvas.bottom - inset, Math.max(top + 120, composer.top - inset))
      setDetailPosition({
        left, width, top: panelBottom, anchoredAbove: true,
        maxHeight: Math.max(1, panelBottom - top), placement: 'top',
      })
      return
    }
    const width = Math.min(360, visibleWidth - 2 * inset)
    const left = Math.max(visibleLeft + inset, Math.min(triggerRect.left, visibleLeft + visibleWidth - width - inset))
    const maxHeight = Math.max(1, Math.min(window.innerHeight * 0.7, visibleHeight - 2 * inset))
    const height = Math.min(statsPopoverRef.current?.offsetHeight ?? 0, maxHeight)
    const above = triggerRect.top - height - inset
    const fitsAbove = above >= visibleTop + inset
    const top = Math.max(visibleTop + inset, Math.min(fitsAbove ? above : triggerRect.bottom + inset, visibleTop + visibleHeight - height - inset))
    setDetailPosition({ left, top, width, maxHeight, placement: fitsAbove ? 'top' : 'bottom' })
  }, [currentTrigger])

  const openDetail = useCallback(
    (kind: StatsPanelKind, trigger?: HTMLElement | null) => {
      const available =
        kind === 'session'
          ? sessionDetail !== undefined
          : kind === 'token'
            ? tokenDetail !== undefined
            : contextDetail !== undefined
      if (!available) return
      if (window.matchMedia('(pointer: coarse)').matches) textareaRef.current?.blur()
      if (detailKind === kind) {
        closeDetail()
        return
      }
      if (closeTimerRef.current !== null) {
        clearTimeout(closeTimerRef.current)
        closeTimerRef.current = null
      }
      if (detailKind === null) setPopoverOpen(false)
      else statsPopoverRef.current?.scrollTo({ top: 0 })
      setDetailKind(kind)
      updateDetailPosition(trigger)
      if (kind === 'context') {
        setContextBreakdown(undefined)
        setContextBreakdownState('loading')
      }
    },
    [closeDetail, contextDetail, detailKind, sessionDetail, tokenDetail, updateDetailPosition],
  )

  // Mount the portal, measure its height, then animate it in and settle placement.
  useEffect(() => {
    if (detailKind === null) {
      setPopoverOpen(false)
      return undefined
    }
    const frame = requestAnimationFrame(() => {
      updateDetailPosition()
      setPopoverOpen(true)
    })
    return () => cancelAnimationFrame(frame)
  }, [detailKind, updateDetailPosition])

  useEffect(() => {
    if (detailKind === null) return
    updateDetailPosition()
    const handleResize = (): void => updateDetailPosition()
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        closeDetail()
      } else if (event.key === 'Tab') {
        const buttons = statsPopoverRef.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')
        if (!buttons?.length) return
        const first = buttons[0], last = buttons[buttons.length - 1]
        if (event.shiftKey && (document.activeElement === first || document.activeElement === statsPopoverRef.current)) {
          event.preventDefault()
          last.focus()
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault()
          first.focus()
        }
      }
    }
    window.visualViewport?.addEventListener('resize', handleResize)
    window.visualViewport?.addEventListener('scroll', handleResize)
    window.addEventListener('resize', handleResize)
    window.addEventListener('scroll', handleResize, true)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      window.visualViewport?.removeEventListener('resize', handleResize)
      window.visualViewport?.removeEventListener('scroll', handleResize)
      window.removeEventListener('resize', handleResize)
      window.removeEventListener('scroll', handleResize, true)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [closeDetail, detailKind, updateDetailPosition])

  useEffect(() => {
    if (detailKind === null) return undefined
    const popover = statsPopoverRef.current
    if (popover === null || typeof ResizeObserver === 'undefined') return undefined
    const observer = new ResizeObserver(() => updateDetailPosition())
    observer.observe(popover)
    if (formRef.current) observer.observe(formRef.current)
    if (statsRowRef.current) observer.observe(statsRowRef.current)
    return () => observer.disconnect()
  }, [detailKind, updateDetailPosition])

  useEffect(() => {
    return () => {
      if (closeTimerRef.current !== null) clearTimeout(closeTimerRef.current)
    }
  }, [])

  const compactDetail = mobileUsageAnchor !== undefined
  useLayoutEffect(() => {
    if (detailKind !== null && !statsPopoverRef.current?.contains(document.activeElement)) {
      statsPopoverRef.current?.focus({ preventScroll: true })
    }
  }, [detailKind, compactDetail])

  useEffect(() => {
    if (
      (detailKind === 'session' && sessionDetail === undefined) ||
      (detailKind === 'token' && tokenDetail === undefined) ||
      (detailKind === 'context' && contextDetail === undefined)
    ) {
      setDetailKind(null)
    }
  }, [contextDetail, detailKind, sessionDetail, tokenDetail])

  useEffect(() => {
    if (detailKind !== 'context' || sessionId === undefined) return
    let cancelled = false
    setContextBreakdown(undefined)
    setContextBreakdownState('loading')
    if (typeof client.contextBreakdown !== 'function') {
      setContextBreakdownState('unavailable')
      return undefined
    }
    void client
      .contextBreakdown(sessionId)
      .then(result => {
        if (cancelled) return
        setContextBreakdown(result)
        setContextBreakdownState(result === undefined ? 'unavailable' : 'ready')
      })
      .catch(() => {
        if (cancelled) return
        setContextBreakdown(undefined)
        setContextBreakdownState('unavailable')
      })
    return () => {
      cancelled = true
    }
  }, [client, detailKind, sessionId])

  const detailPopoverTestId =
    detailKind === 'session'
      ? 'stats-session-popover'
      : detailKind === 'context'
        ? 'stats-context-popover'
        : 'stats-detail-popover'
  const detailPopoverLabel =
    detailKind === 'session' ? '会话统计' : detailKind === 'context' ? '上下文明细' : '本会话 Token 用量'

  const resolvedContextDetail = useMemo<ResolvedContextDetail | undefined>(() => {
    if (detailKind !== 'context' || contextDetail === undefined) return undefined
    if (contextBreakdownState === 'idle' || contextBreakdownState === 'loading') {
      return { ...contextDetail, loading: true, rows: [], segments: [], estimated: false }
    }
    const breakdown = contextBreakdown ?? usage?.historyStats?.breakdown
    if (breakdown === undefined) {
      return {
        ...contextDetail,
        loading: false,
        unavailable: true,
        rows: [],
        segments: [],
        estimated: false,
      }
    }
    // Avoid walking the transcript on every streaming delta for a closed panel.
    let messagesTokens = breakdown.messagesTokens
    if (messagesTokens === undefined) {
      let chars = 0
      for (const message of messages) {
        chars += (message.text?.length ?? 0) + (message.reasoning?.length ?? 0) + (message.toolOutput?.length ?? 0)
      }
      if (chars) messagesTokens = Math.ceil(chars / 4)
    }
    const toolsTokens = breakdown.toolsTokens
    const systemTokens = breakdown.systemTokens
    const items: { key: 'system' | 'tools' | 'messages'; label: string; tokens?: number }[] = [
      { key: 'system', label: '系统提示词', tokens: systemTokens },
      { key: 'tools', label: '工具定义', tokens: toolsTokens },
      { key: 'messages', label: '对话消息', tokens: messagesTokens },
    ]
    const present = items.filter(
      (item): item is { key: 'system' | 'tools' | 'messages'; label: string; tokens: number } =>
        item.tokens !== undefined && Number.isFinite(item.tokens) && item.tokens >= 0,
    )
    const totalTokens = present.reduce((sum, item) => sum + item.tokens, 0)
    const rows: UsageDetailRow[] = []
    const approximate = breakdown.estimated !== false ? '~' : ''
    if (systemTokens === undefined) {
      rows.push({ label: '系统提示词', value: '— · Host 未暴露', muted: true })
    } else {
      rows.push({ label: '系统提示词', value: `${approximate}${formatTokens(systemTokens)}` })
    }
    if (toolsTokens !== undefined && Number.isFinite(toolsTokens) && toolsTokens >= 0) {
      rows.push({ label: '工具定义', value: `${approximate}${formatTokens(toolsTokens)}` })
    }
    if (messagesTokens !== undefined && Number.isFinite(messagesTokens) && messagesTokens >= 0) {
      rows.push({ label: '对话消息', value: `${approximate}${formatTokens(messagesTokens)}` })
    }
    return {
      ...contextDetail,
      loading: false,
      unavailable: false,
      estimated: breakdown.estimated === true,
      rows,
      segments:
        totalTokens > 0
          ? present.map(item => ({
              key: item.key,
              label: item.label,
              tokens: item.tokens,
              percent: (item.tokens / totalTokens) * 100,
            }))
          : [],
    }
  }, [detailKind, contextBreakdown, contextBreakdownState, contextDetail, messages, usage])

  const contextPercent = contextDetail?.percent
  const contextRingDash =
    contextPercent !== undefined
      ? `${(Math.min(100, contextPercent) / 100) * CONTEXT_RING_CIRCUMFERENCE} ${CONTEXT_RING_CIRCUMFERENCE}`
      : undefined

  const writerDisabled = busy || reading || (sending && writerWait !== 'waiting') || !connected || !hasSession || readOnly
  const continueHere = (action: () => void) => {
    if (writerDisabled || document.hidden) return
    const request = harnessRequest.current
    if (!request) {
      if (!waitingForWriter && !draft.snapshot().sending) action()
      return
    }
    // A retry may already be on the wire. Never leave this session until the
    // Host confirms it rejected the original message.
    if (!waitingForWriter || request.controller.signal.aborted) return
    request.afterCancel = action
    request.controller.abort()
  }
  const writeOptions = (
    <SessionWriteNotice visible={inlineControl || menu === 'input-control'}
      control={writeControl} onControl={onControlSession} onFork={onForkLockedSession}
      harnessWriterHeld={harnessQueue && retrySend ? writerWait ?? 'stopped' : undefined}
      continueHere={harnessQueue && retrySend ? continueHere : undefined}
      onHandoffHarness={harnessQueue && retrySend ? onHandoffHarness : undefined}
      automaticInput={automaticInput}
      hasDraft={Boolean(value.trim() || images.length)} connected={connected} observed={observedState}
      onQueue={!goalDraft && !automaticInput && onQueueExternal ? async () => {
        const current = draft.snapshot()
        if (current.sending || current.reading || (!current.text.trim() && !current.images.length)) return
        draft.update({ sending: true })
        try {
          await onQueueExternal(current.text.trim(), current.images.length ? current.images : undefined)
          const latest = draft.snapshot()
          draft.update({ text: latest.text === current.text ? '' : latest.text,
            images: latest.images.filter(image => !current.images.includes(image)), imageError: '' })
          closeMenu()
          refreshQueue()
        } catch (error) {
          showToast('error', errorMessage(error, '尚未确认是否排队，请核对原会话。草稿已保留。'))
        } finally { draft.update({ sending: false }) }
      } : undefined}
      disabled={writerDisabled}
      busy={busy} setBusy={setBusy} showToast={showToast} />
  )

  const feedback = toast && (
    <div className={`composer-toast ${toast.kind}`} data-testid="composer-toast" data-state={toast.kind} role="status">
      <span className="composer-toast-text">{toast.text}</span>
      <button type="button" className="composer-toast-close" title="关闭提示" aria-label="关闭提示" onClick={() => setToast(null)}>
        <IconX size={13} />
      </button>
    </div>
  )
  const plusOpen = menu === 'plus' || menu === 'input-control'
  const inputForm = (
    <form
      ref={formRef}
      className={
        readOnly
          ? 'composer composer-readonly'
          : popOpen
            ? 'composer composer-open'
            : 'composer'
      }
      onSubmit={event => {
        event.preventDefault()
        submit()
      }}
      onDragOver={event => {
        if (!event.dataTransfer.types.includes('Files')) return
        event.preventDefault()
        event.dataTransfer.dropEffect = 'copy'
      }}
      onDrop={event => {
        const { files, types } = event.dataTransfer
        if (!files.length && !types.includes('Files')) return
        event.preventDefault()
        if (!canAttach) return showToast('error', '当前会话不支持图片，请发送文字。')
        if (!files.length) return showToast('error', '无法读取拖入的文件，请用「+」选择图片。')
        void draft.addFiles(Array.from(files))
      }}
    >
      {showModelStatus && <div className="agent-availability model-availability" data-testid="model-availability">
        <div className="availability-copy" id={modelStatusId} role="status" aria-busy={modelsLoading}>
          <strong><IconAlertCircle size={17} />{unavailableHarnessModel ? '当前模型不可用' : '模型列表读取失败'}</strong>
          {unavailableHarnessModel && <span>当前电脑未提供 {unavailableHarnessModel.provider} / {unavailableHarnessModel.model}。
            {hasAlternatives ? '请切换模型或刷新。' : '请检查 DSH 模型配置后刷新。'}{hasUnsentDraft && '草稿已保留。'}</span>}
          {modelsError && !modelsLoading && <span>{unavailableHarnessModel && '刷新失败。'}{modelsError}</span>}
        </div>
        <div className="availability-actions">
          <button type="button" data-testid="refresh-models" aria-label="刷新模型列表" aria-disabled={modelsLoading || busy}
            onClick={() => { if (!modelsLoading && !busy) onReloadModels() }}>
            <IconRefresh size={15} />{modelsLoading ? '刷新中…' : '刷新'}
          </button>
          {hasAlternatives && !modelsError && <button type="button" data-testid="choose-model" disabled={modelsLoading || busy}
            aria-haspopup="menu" aria-expanded={menu === 'models'} onKeyDown={openMenuWithArrows} onClick={openModels}>
            选择模型
          </button>}
        </div>
      </div>}
      {!popOpen && feedback}

      {canAttach && <input hidden ref={imageInput} type="file" multiple accept={PROMPT_IMAGE_TYPES.join(',')}
        aria-label="选择图片" data-testid="composer-image-input"
        onChange={event => {
          const files = Array.from(event.currentTarget.files ?? [])
          event.currentTarget.value = ''
          void draft.addFiles(files)
        }} />}
      {images.length > 0 && <div className="composer-images" aria-label="待发送图片">
        {images.map((image, index) => (
          <div className="composer-image" key={index}>
            <AttachmentPreview testId="composer-image-preview" name={image.name}
              src={draftImagePreview(image)} original={image} />
            <button type="button" disabled={sending} className="composer-image-remove" data-testid="remove-image"
              aria-label={`移除图片 ${image.name}`}
              onClick={() => draft.update({ images: images.filter((_, i) => i !== index), imageError: '' })}>
              <IconX size={13} />
            </button>
          </div>
        ))}
      </div>}
      {reading && <p className="composer-image-note" role="status">正在读取图片…</p>}
      {imageError && <p className="composer-image-note" role="alert">{imageError}</p>}
      <label className="sr-only" htmlFor="composer-input">
        输入消息
      </label>
      <textarea
        id="composer-input"
        ref={textareaRef}
        data-testid="composer-input"
        aria-describedby={showModelStatus ? modelStatusId : undefined}
        value={value}
        rows={1}
        placeholder={
          readOnly
            ? readOnlyReason ?? '此会话仅支持查看历史'
            : startingSession ? '写下任务，再选择智能体和目录…' : placeholder
        }
        disabled={readOnly || (!connected && !hasSession)}
        onChange={event => setValue(event.target.value)}
        onKeyDown={handleKeyDown}
        onPaste={event => {
          if (canAttach) {
            if (draft.paste(event.clipboardData)) event.preventDefault()
          } else if (event.clipboardData.files.length || event.clipboardData.types.includes('Files')) {
            event.preventDefault()
            showToast('error', '当前会话不支持图片，请发送文字。')
          }
        }}
        autoComplete="off"
        enterKeyHint={startingSession ? 'next' : 'send'}
        spellCheck={false}
      />

      <div className="composer-bar">
        <div className="composer-left">
          <button
            type="button"
            className={plusOpen ? 'composer-plus active' : 'composer-plus'}
            data-testid="composer-plus"
            title="添加与操作"
            aria-label="添加与操作"
            aria-haspopup="menu"
            aria-expanded={plusOpen}
            onKeyDown={openMenuWithArrows}
            onClick={event => plusOpen ? closeMenu() : toggleMenu('plus', event)}
          >
            <IconPlus size={17} />
          </button>

          {canSetPermission && (<button
            type="button"
            className="composer-pill"
            data-testid="composer-permission"
            title={`切换权限模式 · ${permissionLabel}`}
            aria-label={`选择权限模式：${permissionLabel}`}
            aria-haspopup="menu"
            aria-expanded={menu === 'permissions'}
            onKeyDown={openMenuWithArrows}
            onClick={event => toggleMenu('permissions', event)}
          >
            <IconShield size={13} />
            <span className="composer-pill-label">{permissionLabel}</span>
            <IconChevronDown size={12} className="composer-permission-chevron" />
          </button>)}
        </div>

        <div className="composer-right">
          {canSelectModel && (<button
            type="button"
            className="composer-model"
            ref={modelTrigger}
            data-testid="composer-model"
            title={modelHint}
            aria-label={modelHint}
            aria-haspopup="menu"
            aria-expanded={menu === 'models'}
            onKeyDown={openMenuWithArrows}
            onClick={openModels}
          >
            <span className="composer-model-label">{modelLabel.name}</span>
            {(unavailableHarnessModel || modelLabel.detail) && (
              <span className="composer-model-effort">{unavailableHarnessModel ? '不可用' : modelLabel.detail}</span>
            )}
            <IconChevronDown size={12} className="composer-model-chevron" />
          </button>)}

          {running && !waitingForWriter && !(harnessQueue && followUpDraft && !sending) && (!stopUnavailable || !followUpDraft) && (
            <button
              type="button"
              className="send-btn stop"
              data-testid="composer-stop"
              data-state="running"
              title={stopUnavailable ? stopReason : '停止生成'}
              aria-label={stopUnavailable ? stopReason : '停止生成'}
              disabled={!connected || !hasSession || readOnly || stopping || stopUnavailable}
              onClick={async () => {
                setStopping(true)
                try { await onCancel() } finally { setStopping(false) }
              }}
            >
              <IconStop size={17} />
            </button>
          )}
          {waitingForWriter && <button type="button" className="send-btn retry-send" data-testid="cancel-writer-wait"
            disabled={writerWait === 'confirming'} onClick={cancelWriterWait}>{writerWait === 'confirming' ? '确认中…' : '取消等待'}</button>}
          {!waitingForWriter && (!running || (followUpDraft && !(harnessQueue && sending))) && (
            <button
              type="submit"
              className={retrySend ? 'send-btn retry-send' : 'send-btn'}
              data-testid="composer-send"
              aria-describedby={showModelStatus ? modelStatusId : undefined}
              data-state={automaticInput ? 'auto' : running && onSteer ? 'steer' : retrySend ? 'retry' : 'idle'}
              title={startingSession ? chooseDestination : canQueueDraft ? `发送消息（${alternateKey}+Enter 临时切换排队或引导）` : automaticInput ? '发送消息' : running && harnessQueue ? '排队发送，当前回复会继续' : running && onSteer ? '追加指令到本轮' : blockedInput === 'acquire' ? '接回输入后可发送' : observingTurn ? '等待当前回复完成' : retrySend ? '向原会话重试发送' : '发送'}
              aria-label={startingSession ? chooseDestination : running && harnessQueue ? '排队发送' : !automaticInput && running && onSteer ? '追加指令' : retrySend ? '重试发送' : '发送消息'}
              disabled={!canSubmit || reading || sending || (!value.trim() && !images.length)}
            >
              {retrySend ? '重试发送' : <IconSend size={17} />}
            </button>
          )}
        </div>
      </div>

      {backend !== 'codex' && (retrySend || onForkLockedSession || onControlSession) && writeOptions}
      {connected && (hint.warn || (backend !== 'codex' && !inlineControl && notice)) && (
        <div className={hint.warn ? 'composer-hint warn' : 'composer-hint'} role="status">{hint.text}</div>
      )}

      {detailKind !== null
        ? createPortal(
            <>
              <div
                className="stats-detail-backdrop"
                data-testid="stats-detail-backdrop"
                onClick={() => closeDetail()}
              />
              <div
                ref={statsPopoverRef}
                id={statsPopoverId}
                className={popoverOpen ? 'stats-detail-popover is-open' : 'stats-detail-popover'}
                data-testid={detailPopoverTestId}
                data-placement={detailPosition.placement}
                data-state={popoverOpen ? 'open' : 'closing'}
                role="dialog"
                aria-modal="true"
                aria-label={detailPopoverLabel}
                tabIndex={-1}
                style={{
                  left: `${detailPosition.left}px`,
                  width: `${detailPosition.width}px`,
                  top: detailPosition.top,
                  translate: detailPosition.anchoredAbove ? '0 -100%' : undefined,
                  maxHeight: detailPosition.maxHeight,
                }}
              >
                {compactDetail && <div className="chat-usage-options" role="group" aria-label="会话用量明细">
                  {(['session', 'token', 'context'] as const).map(kind => {
                    const available = kind === 'session' ? sessionDetail : kind === 'token' ? tokenDetail : contextDetail
                    return <button key={kind} type="button" disabled={!available} aria-pressed={detailKind === kind}
                      data-testid={`chat-usage-${kind}`} onClick={() => {
                        if (detailKind !== kind) openDetail(kind, mobileUsageButton.current)
                      }}>{kind === 'session' ? '轮数与步骤' : kind === 'token' ? 'Token' : '上下文'}</button>
                  })}
                </div>}
                {detailKind === 'token' && tokenDetail ? (
                  <>
                    <div className="stats-detail-head">
                      <span className="stats-detail-title">{detailPopoverLabel}</span>
                      {tokenDetail.total !== undefined ? (
                        <span className="stats-detail-total">{tokenDetail.total}</span>
                      ) : null}
                      <button
                        type="button"
                        className="icon-btn stats-detail-close"
                        data-testid="stats-detail-close"
                        title="关闭"
                        aria-label="关闭用量明细"
                        onClick={() => closeDetail()}
                      >
                        <IconX size={14} />
                      </button>
                    </div>
                    {tokenDetail.rows.length > 0 ? (
                      <div className="stats-detail-rows">
                        {tokenDetail.rows.map(row => (
                          <div className="stats-detail-row" key={row.label}>
                            <span>{row.label}</span>{' '}
                            <span className="stats-detail-value">{row.value}</span>
                          </div>
                        ))}
                      </div>
                    ) : null}
                    {tokenDetail.rows.length > 0 &&
                    (tokenDetail.contextRows.length > 0 || tokenDetail.tps !== undefined) ? (
                      <div className="stats-detail-sep" />
                    ) : null}
                    {tokenDetail.contextRows.length > 0 ? (
                      <div className="stats-detail-rows">
                        {tokenDetail.contextRows.map(row => (
                          <div className="stats-detail-row" key={row.label}>
                            <span>{row.label}</span>{' '}
                            <span className="stats-detail-value">{row.value}</span>
                          </div>
                        ))}
                      </div>
                    ) : null}
                    {tokenDetail.tps !== undefined ? (
                      <div className="stats-detail-rows">
                        <div className="stats-detail-row">
                          <span>解码速度</span>{' '}
                          <span className="stats-detail-value">{tokenDetail.tps}</span>
                        </div>
                      </div>
                    ) : null}
                  </>
                ) : null}

                {detailKind === 'session' && sessionDetail !== undefined ? (
                  <>
                    <div className="stats-detail-head">
                      <span className="stats-detail-title">
                        会话统计{sessionDetail.windowScoped ? '（已加载窗口）' : ''}
                      </span>
                      <button
                        type="button"
                        className="icon-btn stats-detail-close"
                        title="关闭"
                        aria-label="关闭会话统计"
                        onClick={() => closeDetail()}
                      >
                        <IconX size={14} />
                      </button>
                    </div>
                    <div className="stats-detail-rows">
                      {sessionDetail.rows.map(row => (
                        <div className="stats-detail-row" key={row.label}>
                          <span>{row.label}</span>{' '}
                          <span className="stats-detail-value">{row.value}</span>
                        </div>
                      ))}
                    </div>
                  </>
                ) : null}

                {detailKind === 'context' && resolvedContextDetail !== undefined ? (
                  <>
                    <div className="stats-detail-head">
                      <span className="stats-detail-title">
                        上下文已用{contextPercent === undefined ? '' : ` ${contextPercent}%`}
                      </span>
                      <span className="stats-detail-total">{resolvedContextDetail.tokensText}</span>
                      <button
                        type="button"
                        className="icon-btn stats-detail-close"
                        title="关闭"
                        aria-label="关闭上下文明细"
                        onClick={() => closeDetail()}
                      >
                        <IconX size={14} />
                      </button>
                    </div>
                    {resolvedContextDetail.loading ? (
                      <div className="stats-context-loading" data-testid="context-breakdown-loading">
                        <span className="spinner" aria-hidden="true" />
                        <span>正在读取上下文明细…</span>
                      </div>
                    ) : null}
                    {!resolvedContextDetail.loading && resolvedContextDetail.segments.length > 0 ? (
                      <div className="stats-context-bar" aria-hidden="true">
                        {resolvedContextDetail.segments.map(segment => (
                          <span
                            key={segment.key}
                            className={`stats-context-seg seg-${segment.key}`}
                            data-testid="context-segment"
                            style={{ width: `${segment.percent}%` }}
                            title={`${segment.label} ${formatTokens(segment.tokens)} tok · ${
                              resolvedContextDetail.estimated
                                ? '≈ 与 DSH 同口径估算（4 字符/token + 块/角色开销）'
                                : 'Host contextBreakdown 投影'
                            }`}
                          />
                        ))}
                      </div>
                    ) : null}
                    {!resolvedContextDetail.loading && resolvedContextDetail.rows.length > 0 ? (
                      <div className="stats-detail-rows">
                        {resolvedContextDetail.rows.map(row => (
                          <div className="stats-detail-row" key={row.label}>
                            <span>{row.label}</span>{' '}
                            <span
                              className={
                                row.muted === true
                                  ? 'stats-detail-value stats-detail-muted'
                                  : 'stats-detail-value'
                              }
                            >
                              {row.value}
                            </span>
                          </div>
                        ))}
                      </div>
                    ) : null}
                    {!resolvedContextDetail.loading && resolvedContextDetail.estimated ? (
                      <div className="stats-context-note">
                        ≈ 与 DSH 同口径估算（4 字符/token + 块/角色开销）；系统提示词 Host 未暴露
                      </div>
                    ) : null}
                    {!resolvedContextDetail.loading &&
                    !resolvedContextDetail.estimated &&
                    resolvedContextDetail.unavailable !== true ? (
                      <div className="stats-context-note" data-testid="context-breakdown-host">
                        Host 投影数据（contextBreakdown · 与 DSH 桌面一致）
                      </div>
                    ) : null}
                    {!resolvedContextDetail.loading && resolvedContextDetail.unavailable === true ? (
                      <div className="stats-context-note" data-testid="context-breakdown-unavailable">
                        上下文明细不可用（Host 未返回工具定义）
                      </div>
                    ) : null}
                  </>
                ) : null}
              </div>
            </>,
            document.body,
          )
        : null}

      {menu !== null ? (
        <div
          key={menu}
          ref={menuRef}
          className="composer-pop"
          data-testid={menu === 'plus' ? 'composer-plus-menu' : undefined}
          data-menu="true"
          data-kind={menu}
          role="menu"
          aria-label={menu === 'models' ? '选择模型' : menu === 'permissions' ? '权限模式' : menu === 'plus' ? '添加与操作' : '输入权与分支'}
        >
          {feedback}
          {menu === 'plus' ? (
            <>
              <div className="pop-head">
                <span className="pop-title">添加与操作</span>
                <button type="button" className="icon-btn pop-close" title="关闭" aria-label="关闭" onClick={dismissMenu}>
                  <IconX size={15} />
                </button>
              </div>

              {canQueueDraft && <div className="pop-section">
                <CommandRow icon={<IconList size={15} />} title="排队发送" description="当前回复结束后处理这条消息"
                  testId="queue-draft" onClick={() => void submit('queue')} />
              </div>}
              {canAttach && <div className="pop-section">
                <CommandRow
                  icon={<IconPaperclip size={15} />}
                  title="添加图片"
                  description="从相册或文件中选择"
                  testId="attach-image"
                  disabled={reading || sending}
                  onClick={() => {
                    imageInput.current?.click()
                    closeMenu()
                  }}
                />
              </div>}

              {canCreateSession && <div className="pop-section">
                <div className="pop-section-label">会话</div>
                <CommandRow
                  icon={<IconPlus size={15} />}
                  title="新建会话"
                  description="在当前主机 / 工作区创建"
                  testId="new-session-action"
                  disabled={!connected}
                  busy={busy || newSessionBusy}
                  onClick={() => {
                    void handleNewSession()
                  }}
                />
                {controlMenuAvailable && (
                  <CommandRow
                    icon={<IconShield size={15} />}
                    title="输入权与分支"
                    description="查看当前输入权和可用操作"
                    testId="session-control-menu"
                    onClick={() => setMenu('input-control')}
                  />
                )}
              </div>}

              {(isHarness || backend === 'codex') && canConfigure && (<div className="pop-section">
                <div className="pop-section-label">任务</div>
                <CommandRow
                  icon={<IconSparkle size={15} />}
                  title="目标"
                  code="/goal"
                  description="设置或查看长期任务目标"
                  testId="command-goal"
                  disabled={!connected}
                  onClick={() => insertCommand('/goal ')}
                />
                {isHarness && <>
                <CommandRow
                  icon={<IconList size={15} />}
                  title="计划"
                  code="/plan"
                  description="进入或退出计划模式"
                  testId="command-plan"
                  disabled={!hasSession}
                  busy={busy}
                  onClick={() => {
                    void runHostCommand('/plan')
                  }}
                />
                <CommandRow
                  icon={<IconMessageSquare size={15} />}
                  title="反馈"
                  code="/feedback"
                  description="发送关于当前会话的反馈"
                  testId="command-feedback"
                  disabled={!connected}
                  onClick={() => insertCommand('/feedback ')}
                />
                </>}
              </div>)}

              <div className="pop-section">
                <div className="pop-section-label">指令</div>
                {isHarness && canConfigure && (<CommandRow
                  icon={<IconRefresh size={15} />}
                  title="压缩"
                  code="/compact"
                  description="压缩以上对话内容"
                  testId="command-compact"
                  disabled={!hasSession}
                  busy={busy}
                  onClick={() => {
                    void runHostCommand('/compact')
                  }}
                />)}
                {canSetPermission && (<CommandRow
                  icon={<IconShield size={15} />}
                  title="权限"
                  code="permission"
                  description="切换权限预设（沙箱模式与审批策略）"
                  testId="menu-permission"
                  disabled={!hasSession}
                  chevron
                  onClick={() => setMenu('permissions')}
                />)}
                {canSelectModel && (<CommandRow
                  icon={<IconCpu size={15} />}
                  title="模型"
                  code="model"
                  description="选择本会话使用的模型"
                  testId="menu-model"
                  disabled={!hasSession}
                  chevron
                  onClick={() => openModels()}
                />)}
                <CommandRow
                  icon={<IconDownload size={15} />}
                  title="下载日志"
                  code="export"
                  description="将当前会话导出为 Markdown"
                  testId="command-export"
                  disabled={!hasSession}
                  busy={busy}
                  onClick={() => {
                    void handleDownloadLogs()
                  }}
                />
              </div>
            </>
          ) : menu === 'input-control' ? (
            <>
              <div className="pop-head">
                <button type="button" className="icon-btn pop-back" aria-label="返回" onClick={() => setMenu('plus')}>
                  <IconChevronRight size={16} style={{ transform: 'rotate(180deg)' }} />
                </button>
                <span className="pop-title">输入权与分支</span>
                <button type="button" className="icon-btn pop-close" aria-label="关闭输入权选项" onClick={closeMenu}>
                  <IconX size={15} />
                </button>
              </div>
              {writeOptions}
            </>
          ) : menu === 'models' ? (
            <>
              {pickerHeading('选择模型' + (models && !modelsLoading && !modelsError
                ? ` · ${models.groups.reduce((total, group) => total + group.models.length, 0)}` : ''))}

              {unlistedCodexModel && (
                <div className="pop-empty" data-testid="current-codex-model" role="status">
                  <span className="pop-item-title">当前会话 · {[modelLabel.name, modelLabel.detail].filter(Boolean).join(' · ')}</span>
                </div>
              )}
              {unavailableHarnessModel && !modelsLoading && !modelsError && (
                <div className="pop-error" data-testid="unavailable-harness-model" role="status">
                  <span>当前主机未提供 {unavailableHarnessModel.provider} / {unavailableHarnessModel.model}。{hasAlternatives ? '请选择其他模型。' : '请检查 DSH 的模型配置。'}</span>
                  <button type="button" className="btn-ghost" onClick={onReloadModels}>
                    <IconRefresh size={13} />
                    刷新
                  </button>
                </div>
              )}
              {modelsLoading ? (
                <div className="pop-loading" role="status">
                  <span className="spinner" aria-hidden="true" />
                  正在读取模型列表…
                </div>
              ) : modelsError !== undefined ? (
                <div className="pop-error" role="alert">
                  <span>{modelsError}</span>
                  <button type="button" className="btn-ghost" onClick={onReloadModels}>
                    <IconRefresh size={13} />
                    重试
                  </button>
                </div>
              ) : models === undefined || models.groups.length === 0 ? (
                !unavailableHarnessModel && <div className="pop-empty">该主机没有可用的模型目录。</div>
              ) : (
                <div className="pop-scroll">
                  {models.groups.flatMap(group => group.models.filter(option =>
                    group.id === models.current.provider && option.id === models.current.model && option.serviceTiers?.length
                  ).map(option => (
                    <div className="pop-section" role="group" aria-label="速度" key={group.id + ':speed'}>
                      <div className="pop-section-label">速度{models.current.serviceTier === undefined && ' · 沿用会话设置'}</div>
                      {[{id: null, name: '标准', description: undefined}, ...(option.serviceTiers ?? [])].map(tier => {
                        const active = models.current.serviceTier === tier.id
                        return (
                          <button key={tier.id ?? ''} className={active ? 'pop-item active' : 'pop-item'}
                            role="menuitemradio" aria-checked={active} type="button" aria-disabled={busy}
                            onClick={() => void handleSelectModel(group, option, undefined, tier.id)}>
                            <span className="pop-item-body">
                              <span className="pop-item-title">{tierName(tier)}</span>
                              {tier.description && <span className="pop-item-sub">{tierDescription(tier.description)}</span>}
                            </span>
                            {active && <span className="pop-check" aria-hidden="true">✓</span>}
                          </button>
                        )
                      })}
                    </div>
                  )))}
                  {models.groups.flatMap(group => group.models.filter(option =>
                    group.id === models.current.provider && option.id === models.current.model && option.reasoning?.efforts.length
                  ).map(option => (
                    <div className="pop-section" key={group.id + ':effort'}>
                      <div className="pop-section-label">推理强度</div>
                      <div className="pop-efforts" role="group" aria-label="推理强度">
                        {option.reasoning?.efforts.map(effort => {
                          const active = effort.id === (models.current.reasoningEffort ?? option.reasoning?.defaultEffort)
                          return (
                            <button key={effort.id} className={active ? 'pop-item active' : 'pop-item'}
                              role="menuitemradio" aria-checked={active} type="button"
                              aria-disabled={busy} onClick={() => void handleSelectModel(group, option, effort.id)}>
                              <span className="pop-item-body"><span className="pop-item-title">{effort.name}</span></span>
                              {active && <span className="pop-check" aria-hidden="true">✓</span>}
                            </button>
                          )
                        })}
                      </div>
                    </div>
                  )))}
                  {models.groups.map(group => (
                    <div className="pop-section" role="group" aria-label={group.name} key={group.id}>
                      <div className="pop-section-label">{group.name}</div>
                      {group.models.map(option => {
                        const active = models.current.provider === group.id && models.current.model === option.id
                        return (
                          <button
                            type="button"
                            key={option.id}
                            className={active ? 'pop-item active' : 'pop-item'}
                            data-testid="model-option"
                            data-model-id={option.id}
                            role="menuitemradio"
                            aria-checked={active}
                            aria-disabled={busy}
                            onClick={() => {
                              void handleSelectModel(group, option)
                            }}
                          >
                            <span className="pop-item-body">
                              <span className="pop-item-title">{option.name}</span>
                            </span>
                            {active ? <span className="pop-check" aria-hidden="true">✓</span> : null}
                          </button>
                        )
                      })}
                    </div>
                  ))}
                </div>
              )}
            </>
          ) : (
            <>
              {pickerHeading('权限模式 · ' + permissionLabel)}

              <div className="pop-scroll">
                {permissionOptions.map(option => {
                  const active = option.id === permission
                  return (
                    <button
                      type="button"
                      key={option.id}
                      className={active ? 'pop-item active' : 'pop-item'}
                      data-testid="permission-option"
                      data-preset={option.id}
                      role="menuitemradio"
                      aria-checked={active}
                      disabled={!hasSession}
                      aria-disabled={busy}
                      onClick={() => {
                        void applySelection(() => onSelectPermission(option.id), '切换权限模式失败')
                      }}
                    >
                      <span className="pop-item-body">
                        <span className="pop-item-title">{option.label}</span>
                        <span className="pop-item-sub">{option.description}</span>
                      </span>
                      <span className="pop-check" aria-hidden="true" style={{ visibility: active ? 'visible' : 'hidden' }}>✓</span>
                    </button>
                  )
                })}
                <div className="pop-note">权限由 Host 执行，客户端只发送切换请求。</div>
              </div>
            </>
          )}

          {actionError !== undefined ? <div className="pop-error pop-error-inline" role="alert">{actionError}</div> : null}
        </div>
      ) : null}
    </form>
  )

  return (
    <>
      {!connected && <div className="composer-hint" role="status">{hint.text}</div>}
      {stopUnavailable && !followUpDraft && !hint.warn && connected &&
        <div className="composer-hint" role="status">{stopReason}</div>}
      {backend === 'codex' && hasSession && sessionId && connected && (
        <CodexQueue key={sessionId} client={client} sessionId={sessionId} receipt={queueReceipt} draft={draft} ready={canSend} />
      )}
      {inputForm}
      {hasStats && mobileUsageAnchor && createPortal(
        <button ref={mobileUsageButton} type="button" className="message-action-btn chat-usage-button"
          aria-label="查看本会话用量" title="查看本会话用量" data-testid="chat-usage-trigger"
          aria-haspopup="dialog" aria-expanded={detailKind !== null} aria-controls={detailKind ? statsPopoverId : undefined}
          onClick={event => openDetail(sessionDetail ? 'session' : tokenDetail ? 'token' : 'context', event.currentTarget)}>
          <IconGauge size={16} /><span className="chat-usage-label">用量</span>
        </button>, mobileUsageAnchor)}
      {hasStats && !compactDetail && (
        <div className="composer-stats" data-testid="composer-stats" ref={statsRowRef}>
          {sessionDetail && <button
            type="button"
            className="stats-session-trigger"
            data-testid="stats-session-trigger"
            aria-haspopup="dialog"
            aria-expanded={detailKind === 'session'}
            aria-label={`查看会话统计，${stats.turns} 轮，${stats.steps} 步`}
            title="查看会话统计"
            onClick={event => openDetail('session', event.currentTarget)}
          >
            {sessionSummary}
          </button>}

          {tokenDetail && <button
            type="button"
            className="stats-detail-trigger"
            data-testid="stats-detail-trigger"
            aria-haspopup="dialog"
            aria-expanded={detailKind === 'token'}
            aria-label="查看本会话 Token 用量明细"
            title="查看本会话 Token 用量明细"
            onClick={event => openDetail('token', event.currentTarget)}
          >
            <IconDatabase size={14} />
            {usageItems.length > 0 ? (
              usageItems.map(item => (
                <span
                  key={item.testId}
                  className={`composer-stat ${item.className}`}
                  data-testid={item.testId}
                  title={item.title}
                >
                  {item.text}
                </span>
              ))
            ) : (
              <span>Token 用量</span>
            )}
          </button>}

          {contextDetail && (
            <button
              type="button"
              className="stats-context-trigger"
              data-testid="stats-context-trigger"
              aria-haspopup="dialog"
              aria-expanded={detailKind === 'context'}
              aria-label="查看上下文明细"
              title={stats.contextTitle ?? '查看上下文明细'}
              onClick={event => openDetail('context', event.currentTarget)}
            >
              <span
                className="composer-stat stat-context"
                data-testid="stat-context"
                title={stats.contextTitle ?? '上下文占用'}
              >
                {contextPercent !== undefined && contextRingDash !== undefined ? (
                  <>
                    <svg
                      className="context-ring"
                      data-testid="context-ring"
                      width="14"
                      height="14"
                      viewBox="0 0 14 14"
                      role="img"
                      aria-label={`上下文已用 ${contextPercent}%`}
                    >
                      <circle className="context-ring-track" cx="7" cy="7" r={CONTEXT_RING_RADIUS} />
                      <circle
                        className="context-ring-value"
                        cx="7"
                        cy="7"
                        r={CONTEXT_RING_RADIUS}
                        strokeDasharray={contextRingDash}
                        transform="rotate(-90 7 7)"
                      />
                    </svg>
                    <span className="context-ring-percent">{contextPercent}%</span>
                  </>
                ) : (
                  stats.context
                )}
              </span>
            </button>
          )}
        </div>
      )}
    </>
  )
}
