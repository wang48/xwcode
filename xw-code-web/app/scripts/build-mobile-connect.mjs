import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'

// Both native projects load a local page before the server origin is known.
// Inline the Web login component and its styles so file:// needs no network or module loader.
const root = fileURLToPath(new URL('../', import.meta.url))
const result = await build({
  root,
  mode: 'mobile-connect',
  define: { 'process.env.NODE_ENV': '"production"' },
  build: {
    write: false, sourcemap: false,
    lib: { entry: 'src/mobile-connect.tsx', name: 'XWConnect', formats: ['iife'] },
  },
})
const { output } = Array.isArray(result) ? result[0] : result
const js = output.find(file => file.type === 'chunk' && file.isEntry).code
const script = js.replace(/<\/script/gi, '<\\/script').replace(/\r\n?/g, '\n')
const hash = createHash('sha256').update(script).digest('base64')
const css = output.find(file => file.fileName.endsWith('.css')).source
const licenses = output.filter(file => /licenses\.(md|txt)$/i.test(file.fileName))
  .map(file => file.source).join('\n').replaceAll('--', '—')
const dist = new URL('../../../xw-code-mobile-web/', import.meta.url)
await mkdir(dist, { recursive: true })
await writeFile(new URL('connect.html', dist), `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>XW Code</title>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'sha256-${hash}'; style-src 'unsafe-inline'; img-src data: blob:; connect-src 'none'; base-uri 'none'; form-action 'none'">
<meta name="referrer" content="no-referrer">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="theme-color" content="#181818"><style>${css}</style></head>
<body><div id="root"></div><script>${script}</script></body></html>
<!-- ${licenses} -->`)
