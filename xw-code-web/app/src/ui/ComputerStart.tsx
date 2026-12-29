import { useEffect, useState } from 'react'
import { IconChevronRight, IconMonitor, IconPlus } from './icons'
import { ConnectedDevices } from './ConnectedDevices'
import './computer-start.css'

interface Props {
  signedIn: boolean
  settingsSection: string | null
  onOpen: () => void
  guide?: boolean
}

export function ComputerStart({ signedIn, settingsSection, onOpen, guide }: Props) {
  const home = window.desktopClient
  const [error, setError] = useState('')
  const [opening, setOpening] = useState(false)
  const [status, setStatus] = useState<Awaited<ReturnType<NonNullable<Window['desktopClient']>['status']>>>()
  useEffect(() => {
    if (!home || settingsSection) return
    let active = true
    let timer: number | undefined
    const read = () => void home.status().then(info => {
      if (!active) return
      setStatus(info)
      if (info.restoring) timer = window.setTimeout(read, 500)
    }).catch(() => { if (active) setError('暂时无法读取本机状态，请打开设置检查连接。') })
    read()
    return () => { active = false; clearTimeout(timer) }
  }, [home, settingsSection])
  const ready = status?.phase === 'ready'
  const configured = ready || status?.configured
  const returning = !configured && status?.hasAddresses
  async function openSetup() {
    try {
      setError('')
      await window.desktopSettings!.open('setup')
    } catch { setError('请从「设置 → 我的电脑」重新打开设置。') }
  }
  const route = status?.route
  const paired = route === 'paired'
  const manage = route === 'paused' || route === 'locked'
  const busy = opening || status?.restoring
  async function openThisComputer() {
    if (!home?.openThisComputer || busy) return
    setOpening(true)
    setError('')
    try { await home.openThisComputer() }
    catch (e) {
      setError(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : '无法打开这台电脑，请检查连接。')
    } finally { setOpening(false) }
  }
  if (home?.openThisComputer) {
    const note = status?.restoring ? '正在恢复上次的工作区…'
      : paired ? '这台电脑已配对，将通过已有账号打开本机会话。'
      : route === 'paused' ? '本机共享已暂停。你可以恢复共享，或解除配对后仅在本机使用。'
      : route === 'locked' ? '无法读取本机配对，请在设置中检查共享状态。'
      : route === 'network' ? '上次的登录地址已关闭。重新开启前请确认网络范围。'
      : ready && !status?.privateWorkspace ? '复用已开启的本机服务，无需再次添加电脑。'
      : '直接使用本机的编程助手，无需配置登录地址。'
    return <div className="computer-start" data-testid="computer-start">
      <section aria-labelledby="computer-start-title" className="local-start">
        <ConnectedDevices />
        <h1 id="computer-start-title">{configured || paired || manage ? '我的电脑' : '欢迎使用 XW Code'}</h1>
        <p role="status">{note}</p>
        <button type="button" className="btn-primary" data-testid="start-this-computer"
          aria-busy={!!busy} disabled={!!busy || (!status && !error)} onClick={openThisComputer}>
          {busy ? (status?.restoring ? '正在恢复…' : '正在打开…') : manage ? '管理本机配对'
            : route === 'network' ? '确认并开启登录地址' : '使用这台电脑'}
        </button>
        {status?.computer && <small className="own-computer-name">{status.computer} · {paired ? '已配对' :
          manage ? '检查共享设置' : ready && !status.privateWorkspace ? '本机服务' : route === 'network' ? '已停用' : '仅本机'}</small>}
        {error && <p role="alert">{error}</p>}
        {!busy && <div className="start-group" role="group" aria-labelledby="existing-account">
          <h2 id="existing-account">跨设备使用</h2>
          <button type="button" className="start-option" data-testid="start-open-computers" onClick={() => { location.hash = 'use-computer' }}>
            <IconMonitor size={22}/><span>使用其他电脑<small>登录已有账号，仅访问其他电脑的会话</small></span><IconChevronRight size={16}/>
          </button>
          {!paired && !manage && <button type="button" className="start-option" data-testid="start-add-computer"
            onClick={() => { location.hash = 'add-computer' }}>
            <IconPlus size={22}/><span>添加这台电脑<small>把本机共享到已有账号，需在本机确认</small></span><IconChevronRight size={16}/>
          </button>}
          {!paired && !manage && route !== 'network' && <button type="button" className="start-link" data-testid="create-address" onClick={openSetup}>
            {ready ? '连接手机或其他设备' : '自建登录地址并连接手机'}
          </button>}
        </div>}
        {guide && <button type="button" id="skip-guide" className="start-link" onClick={() => { location.hash = '' }}>返回主页</button>}
      </section>
    </div>
  }
  const setupButton = home && <button type="button" className={returning || ready ? 'start-link' : 'btn-primary'}
    data-testid="create-address" onClick={openSetup}>
    {ready ? '连接手机或其他电脑' : configured ? '重新开启这台电脑的登录地址' : '设置第一台电脑'}
  </button>
  const useComputer = <button type="button" className={returning || !home ? 'btn-primary' : 'start-option'} data-testid="start-open-computers"
    onClick={home ? () => { location.hash = 'use-computer' } : onOpen}>
    {!home ? signedIn ? '查看电脑列表' : '登录 XW Code' : returning ? '登录并使用其他电脑' : <>
      <IconMonitor size={23}/><span>使用其他电脑<small>打开已有会话，不共享这台电脑</small></span><IconChevronRight size={16}/>
    </>}
  </button>
  return <div className="computer-start" data-testid="computer-start">
    <section aria-labelledby="computer-start-title">
      <ConnectedDevices />
      <h1 id="computer-start-title">{home && !configured && !returning ? '欢迎使用 XW Code' : '我的电脑'}</h1>
      <p>{!home ? signedIn ? '选择一台电脑，继续上次的会话。' : '用同一个账号登录，在这里继续电脑上的会话。'
        : ready ? '登录地址已开启。进入工作区继续会话，或连接手机。'
        : configured ? '这台电脑的登录地址已关闭。重新开启会沿用原来的账号和设置。'
        : returning ? '用之前的登录地址和账号，继续电脑上的会话。'
        : '在电脑上开始编程，随时用手机接着聊。'}</p>
      {ready && <button type="button" className="btn-primary" onClick={() => void home?.openConsole().catch(() => setError('无法打开，请检查这台电脑的连接状态。'))}>进入工作区</button>}
      {returning ? useComputer : setupButton}
      {home ? <>
        <div className="start-group" role="group" aria-labelledby="existing-account">
          <h2 id="existing-account">{configured || returning ? '其他选项' : '已有登录地址'}</h2>
          <button type="button" className="start-option" data-testid="start-add-computer" onClick={() => { location.hash = 'add-computer' }}>
            <IconPlus size={23}/><span>添加这台电脑<small>让手机和其他电脑能访问这里的会话</small></span><IconChevronRight size={16}/>
          </button>
          {!returning && useComputer}
        </div>
        {returning && setupButton}
        {guide && <button type="button" id="skip-guide" className="start-link" onClick={() => { location.hash = '' }}>返回主页</button>}
      </> : useComputer}
      {error && <p role="alert">{error}</p>}
    </section>
  </div>
}
