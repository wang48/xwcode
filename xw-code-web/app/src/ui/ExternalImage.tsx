import { useState } from 'react'
import { messageWebAddress } from './file-client'
import { useFileContext } from './file-context'

// The choice belongs to this one image in this conversation. In particular,
// never remember a site-wide grant or request an image as history is read.
export function ExternalImage({ src, alt }: { src: string; alt: string }) {
  const scope = useFileContext()
  const address = messageWebAddress(src)
  const [choice, setChoice] = useState<{ scope: typeof scope; href: string; failed?: boolean }>()
  if (!address) return <span>{alt || '图片地址不可用'}</span>
  const { href, origin } = address
  const requested = choice?.scope === scope && choice.href === href
  if (requested && !choice.failed) {
    return <img className="local-image-external" referrerPolicy="no-referrer" src={href} alt={alt}
      onError={() => setChoice({ scope, href, failed: true })} />
  }
  return (
    <button type="button" className="external-image-request" data-testid="load-external-image"
      onClick={() => setChoice({ scope, href })}>
      <span>{requested ? '加载失败，重试' : '加载外部图片'} · <bdi dir="ltr">{origin}</bdi></span>
      <span>将连接此站点，浏览器可能发送该站点的 Cookie。</span>
    </button>
  )
}
