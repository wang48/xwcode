import { memo, useMemo } from 'react'
import type { Element, Root } from 'hast'
import ReactMarkdown, { defaultUrlTransform, type Components } from 'react-markdown'
import remarkCjkFriendly from 'remark-cjk-friendly/parseOnly'
import remarkGfm from 'remark-gfm'
import { isExternalUrl, messageWebAddress } from './file-client'
import { FileRef, LocalImage } from './local-files'
import { wrapMarkdownTables } from './markdown-tables'

/**
 * Full Markdown rendering for assistant messages.
 *
 * Uses the MIT-licensed `react-markdown` + `remark-gfm` stack, which turns
 * markdown into React elements directly (no `dangerouslySetInnerHTML`, raw HTML
 * in messages stays inert). GFM adds headings, tables, task lists, ordered
 * lists, blockquotes, strikethrough and autolinks on top of CommonMark.
 *
 * The streaming cursor is appended after the rendered content; the previous
 * home-grown parser only understood a small subset of Markdown, which made
 * `#` headings and markdown tables appear as literal text in the transcript.
 */

const REMARK_PLUGINS = [remarkGfm, remarkCjkFriendly]
const REHYPE_PLUGINS = [wrapMarkdownTables, separateLinkedImages]

// A preview/load button must not be nested inside a link. Keep the label
// clickable and render any associated image controls next to the link.
function separateLinkedImages() {
  return (tree: Root) => visit(tree)
  function visit(parent: Root | Element, linked?: Element[]) {
    for (let i = 0; i < parent.children.length; i++) {
      const node = parent.children[i]
      if (node.type !== 'element') continue
      if (node.tagName === 'a') {
        const images: Element[] = []
        visit(node, images)
        if (images.length) {
          parent.children.splice(i + 1, 0, ...images)
          i += images.length
        }
      } else if (linked && node.tagName === 'img') {
        linked.push(node)
        parent.children[i] = { type: 'text', value: String(node.properties.alt || '打开链接') }
      } else if (node.children.length) visit(node, linked)
    }
  }
}

// Drive paths are opened by our Host file preview. All other URLs use the Markdown sanitizer.
function fileUrlTransform(url: string): string {
  return /^[A-Za-z]:[\\/]/.test(url) ? url : defaultUrlTransform(url)
}

const BARE_URL_BEFORE_CJK =
  /(https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+)(?=[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef])/g

/**
 * GFM autolinks greedily consume trailing CJK text (`http://x（Ctrl+…）即可…`)
 * and turn it into one giant URL. Insert a space after bare URLs that are
 * directly followed by CJK/full-width characters, without touching fenced or
 * inline code.
 */
export function normalizeAutolinkSpacing(text: string): string {
  if (!text.includes('http://') && !text.includes('https://')) return text

  const addSpacing = (segment: string): string => segment.replace(BARE_URL_BEFORE_CJK, '$1 ')

  const transformInline = (line: string): string => {
    let result = ''
    let cursor = 0
    const code = /(`+)([\s\S]*?)\1/g
    let match = code.exec(line)
    while (match !== null) {
      result += addSpacing(line.slice(cursor, match.index))
      result += match[0]
      cursor = code.lastIndex
      match = code.exec(line)
    }
    return result + addSpacing(line.slice(cursor))
  }

  const lines = text.split('\n')
  const output: string[] = []
  let inFence = false
  let fenceMarker = ''
  for (const line of lines) {
    const fence = line.match(/^[ \t]{0,3}(`{3,}|~{3,})/)
    if (fence !== null) {
      const marker = fence[1][0]
      if (!inFence) {
        inFence = true
        fenceMarker = marker
        output.push(line)
        continue
      }
      if (marker === fenceMarker) {
        inFence = false
        output.push(line)
        continue
      }
    }
    output.push(inFence ? line : transformInline(line))
  }
  return output.join('\n')
}

const COMPONENTS: Components = {
  a: ({ href, children }) => {
    let url = typeof href === 'string' ? href : ''
    if (/^(?:https?:)?\/\//i.test(url.trim())) url = messageWebAddress(url)?.href ?? ''
    if (url === '') return <span>{children}</span>
    if (isExternalUrl(url)) {
      return (
        <a href={url} target="_blank" rel="noreferrer noopener">
          {children}
        </a>
      )
    }
    return <FileRef path={url} label={children} />
  },
  img: ({ src, alt }) => {
    const url = typeof src === 'string' ? src : ''
    if (url === '') return null
    return <LocalImage key={url} path={url} alt={alt ?? ''} />
  },
}

export interface MarkdownProps {
  text: string
  streaming?: boolean
}

export const Markdown = memo(function Markdown({ text, streaming = false }: MarkdownProps) {
  const normalized = useMemo(() => normalizeAutolinkSpacing(text), [text])
  return (
    <div className="md">
      <ReactMarkdown remarkPlugins={REMARK_PLUGINS} rehypePlugins={REHYPE_PLUGINS} components={COMPONENTS} urlTransform={fileUrlTransform}>
        {normalized}
      </ReactMarkdown>
      {streaming ? <span className="typing-cursor" aria-hidden="true" /> : null}
    </div>
  )
})
