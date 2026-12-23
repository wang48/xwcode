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
  const [status, setStatus] = useState<Awaited<ReturnType<NonNullable<Window['desktopClient']>['status']>>>()
  useEffect(() => {
    if (!home || settingsSection) return
    let active = true
    void home.status().then(info => { if (active) setStatus(info) }).catch(() => {})
    return () => { active = false }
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
