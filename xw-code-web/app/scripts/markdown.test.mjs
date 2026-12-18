// node --experimental-transform-types --test scripts/markdown.test.mjs
import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ReactMarkdown from 'react-markdown'
import remarkCjkFriendly from 'remark-cjk-friendly/parseOnly'
import remarkGfm from 'remark-gfm'
import { wrapMarkdownTables } from '../src/ui/markdown-tables.ts'

const remarkPlugins = [remarkGfm, remarkCjkFriendly]
const legacyTable = ({ children }) => createElement('div', { className: 'md-table' }, createElement('table', {}, children))
const before = children => ReactMarkdown({ children, remarkPlugins, components: { table: legacyTable } })
const after = children => ReactMarkdown({ children, remarkPlugins, rehypePlugins: [wrapMarkdownTables] })

test('Markdown keeps scroll wrappers, aligned cells, links and images in nested tables', () => {
  const table = [
    '左 | 中 | 右',
    ':--- | :---: | ---:',
    '[文档](https://example.com) | ![图片](./img.png) | **粗体**',
  ]
  const quote = table.map(line => '> ' + line).join('\n')
  const list = ['- 清单', '', ...table.map(line => '  ' + line)].join('\n')
  const source = [table.join('\n'), quote, list, '单列\n:---:\n正文', '```\n' + table.join('\n') + '\n```'].join('\n\n')
  const html = renderToStaticMarkup(after(source))
  assert.equal(html, renderToStaticMarkup(before(source)))
  assert.equal(html.match(/<div class="md-table"><table>/g)?.length, 4)
  for (const align of ['left', 'center', 'right']) assert.ok(html.includes('text-align:' + align))
})

test('the React table tree no longer retains the parsed rows as an extra node prop', () => {
  const source = ['a | b', '--- | ---', ...Array.from({ length: 80 }, (_, i) => i + ' | 内容')].join('\n')
  const oldTable = before(source).props.children
  assert.equal(oldTable.props.node.tagName, 'table')
  const wrapper = after(source).props.children
  assert.equal(wrapper.props.className, 'md-table')
  assert.equal(wrapper.props.children.type, 'table')
  assert.ok(!('node' in wrapper.props) && !('node' in wrapper.props.children.props))
})
