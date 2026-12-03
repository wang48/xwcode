/// <reference types="vite/client" />
import { useId, useLayoutEffect, useRef } from 'react'
import appPackage from '../../package.json' with { type: 'json' }
import license from '../../LICENSE?raw'
import { BrandMark, IconX } from './icons'
import { isDialogBackdrop } from './dialog-backdrop'

export function AboutDialog({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  useLayoutEffect(() => { dialog.current?.showModal() }, [])

  return <dialog className="about-dialog" aria-labelledby={titleId} ref={dialog} onClose={onClose}
    onClick={event => { if (isDialogBackdrop(event)) event.currentTarget.close() }}>
    <article>
      <header>
        <BrandMark size={44} />
        <div><h2 id={titleId}>XW Code</h2><p>网页版 v{appPackage.version}</p></div>
        <button type="button" className="icon-btn" aria-label="关闭关于窗口" onClick={() => dialog.current?.close()}>
          <IconX size={18} />
        </button>
      </header>
      <section><h3>开源许可</h3>
        <details><summary>查看 MIT 许可证</summary><pre>{license}</pre></details>
      </section>
    </article>
  </dialog>
}
