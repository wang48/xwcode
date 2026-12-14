import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { RemoteClient, RemoteHostInfo } from '../lib/types.js'
import { isDialogBackdrop } from './dialog-backdrop'
import { IconX } from './icons'
import { draftHostScope } from './prompt-draft'

interface Props {
  client: RemoteClient
  host: RemoteHostInfo
  hosts: RemoteHostInfo[]
  onChoose: (target: RemoteHostInfo) => void
  onClose: () => void
}

export function HarnessHandoffDialog({ client, host, hosts, onChoose, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const title = useId()
  const [refresh, setRefresh] = useState(0)
  const [targets, setTargets] = useState<RemoteHostInfo[]>()
  const [error, setError] = useState(false)
  useLayoutEffect(() => { dialog.current?.showModal() }, [])
  useEffect(() => {
    let active = true
    // Only request the directory. Do not probe other devices with session data.
    void client.listHosts().then(list => {
      if (active) setTargets(list.filter(item => item.online && item.deviceId && item.deviceId !== host.deviceId &&
        item.identityKey && item.membershipId))
    }, () => { if (active) setError(true) })
    return () => { active = false }
  }, [client, host.deviceId, refresh])

  return <dialog className="about-dialog harness-handoff-dialog" aria-labelledby={title} ref={dialog}
    onClose={onClose} onClick={event => { if (isDialogBackdrop(event)) event.currentTarget.close() }}>
    <article>
      <header>
        <h2 id={title}>在其他主机继续</h2>
        <button type="button" className="icon-btn" aria-label="关闭主机选择" onClick={() => dialog.current?.close()}>
          <IconX size={18} />
        </button>
      </header>
      <p>选择运行原会话的 DSH 主机。验证通过后会带上草稿和附件，需手动发送。</p>
      <div className="handoff-hosts" aria-live="polite">
        {error ? '获取主机列表失败。' : !targets ? '正在查找在线主机…' : !targets.length ? '未找到其他在线主机' :
          targets.map(target => {
            const known = hosts.find(item => draftHostScope(item) === draftHostScope(target))
            return <button key={target.deviceId} type="button" className="btn-ghost" onClick={() => onChoose(target)}>
              <strong>{known?.name || target.name}</strong>
              <span>{[target.platform, target.harnessVersion, target.deviceId.slice(-6)].filter(Boolean).join(' · ')}</span>
            </button>
          })}
      </div>
      <p>只用 XW Code 内置主机？等任务完成，完全退出独立 DSH 后重试。以后从 XW Code 桌面版打开「共享 DSH 窗口」，就能与手机共用会话，无需安装插件。</p>
      <button type="button" className="btn-ghost" disabled={!targets && !error} onClick={() => {
        setTargets(undefined)
        setError(false)
        setRefresh(value => value + 1)
      }}>刷新主机列表</button>
    </article>
  </dialog>
}
