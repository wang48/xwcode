import type { Element, Root } from 'hast'

// A custom React table component receives the entire syntax subtree as
// props.node. Wrap before JSX conversion so only the rendered cells survive.
export function wrapMarkdownTables() {
  return function wrap(parent: Root | Element) {
    for (let index = 0; index < parent.children.length; index++) {
      const child = parent.children[index]
      if (child.type !== 'element') continue
      if (child.tagName === 'table') {
        parent.children[index] = {
          type: 'element', tagName: 'div', properties: { className: ['md-table'] }, children: [child],
        }
      } else if (child.children.length) wrap(child)
    }
  }
}
