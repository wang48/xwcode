// node --expose-gc --experimental-transform-types --test scripts/file-preview.test.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { register } from 'node:module'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { compileFunction } from 'node:vm'
import * as jsx from 'react/jsx-runtime'

register(new URL('./ts-resolve-hooks.mjs', import.meta.url))
const fileClient = await import('../src/ui/file-client.ts')
const { extractImagePathsFromBody: paths, readFileWithCandidates: read } = fileClient
const { SessionHistoryCache } = await import('../src/ui/session-history-cache.ts')

test('message web addresses keep HTTP(S) resources separate from local paths and reject embedded credentials', () => {
  const address = fileClient.messageWebAddress
  assert.equal(address('https://EXAMPLE.invalid:443/image?size=1').href, 'https://example.invalid/image?size=1')
  assert.equal(address('http://example.invalid:8080/a').origin, 'http://example.invalid:8080')
  assert.equal(address('//example.invalid/a').href, 'https://example.invalid/a')
  for (const value of ['notes.md', 'D:/test/photo.png', '#page', 'mailto:hello@example.invalid', 'https://',
    'https://reader@example.invalid/a', '//reader:fixture@example.invalid/image', 'file:///test.txt']) {
    assert.equal(address(value), undefined)
  }
})

test('body paths preserve drives, inline code, adjacent images, exclusions and the gallery limit', () => {
  const text = '![alt](./a.png) `./a.png` ../img/@a-2.JPG prefixD:\\截图\\预览.webp C:/图/1.GIF b.png/c.svg d.ico e.avif'
  assert.deepEqual(paths(text), ['../img/@a-2.JPG', 'D:/截图/预览.webp', 'C:/图/1.GIF', 'b.png', '/c.svg', 'd.ico'])
  assert.deepEqual(paths('a.jpeg a.jpeg ![x](img/b.bmp) ./img/b.bmp c.AvIf d.PNG e.ico f.gifx', ['d.PNG']),
    ['a.jpeg', 'c.AvIf', 'e.ico'])
  const longest = 'x'.repeat(496) + '.png'
  assert.deepEqual(paths(`y${longest} ${longest}`), [longest])
})

test('long failed tokens do not rescan every suffix before the next image', () => {
  // The extension precheck passes. Retrying at every byte took seconds at this size.
  const text = ['x'.repeat(96 * 1024), 'D:/'.repeat(16 * 1024), '.'.repeat(64 * 1024) + 'x.png', 'last.png'].join('\n')
  const start = performance.now()
  assert.deepEqual(paths(text), ['last.png'])
  const elapsed = performance.now() - start
  assert.ok(elapsed < 500, `body scan took ${elapsed.toFixed(1)} ms`)
})

const MiB = 1024 * 1024
function storeLargeMessages(cache) {
  // End this frame before collecting so that the test does not retain the input.
  for (const [mode, prefix] of [['write', 'plain '], ['writePreview', 'data:image/png;base64,abc ']]) {
    const text = JSON.parse(JSON.stringify(prefix + 'x'.repeat(8 * MiB)))
    cache[mode]('host', mode, [{ id: 'm', role: 'assistant', text }], Date.now())
  }
}

test('oversized and prefetched history release the source even after matching a data URI', {
  skip: !global.gc && 'requires node --expose-gc',
}, () => {
  const cache = new SessionHistoryCache({ serverUrl: 'https://test.invalid', account: 'test' }, true)
  global.gc()
  const start = process.memoryUsage().heapUsed
  storeLargeMessages(cache)
  // Measure before other regexes replace V8's most recent match input.
  global.gc()
  const held = process.memoryUsage().heapUsed - start
  assert.ok(held < 2 * MiB, `history retained ${(held / MiB).toFixed(2)} MiB`)
  assert.equal(cache.readFull('host', 'write'), undefined)
  assert.equal(cache.read('host', 'write')[0].text, 'plain ' + 'x'.repeat(8192 - 6) + '…')
  assert.equal(cache.read('host', 'writePreview')[0].text,
    '[内嵌数据] ' + 'x'.repeat(8192 - 'data:image/png;base64,abc '.length) + '…')
})

const complete = { data: 'YQ==', eof: true, bytes: 1 }
const directory = path => ({ path, isDirectory: true })

test('a reconnected client never reuses candidates or directory listings across file contexts', async () => {
  const reads = []
  const listings = []
  let host = 'first'
  const client = {
    async readFile(_session, path) {
      reads.push(path)
      if (path.startsWith(host + '/') || (host === 'second' && path.endsWith('a.png'))) return complete
      throw Error('missing')
    },
    async listDir() { listings.push(host); return [directory(host)] },
  }
  const first = { cacheScope: {} }
  const second = { cacheScope: {} }
  const get = (path, context) => read(client, 'same-session', path, context)
  assert.equal((await get('a.png', first)).path, 'first/a.png')
  reads.length = 0
  assert.equal((await get('a.png', first)).path, 'first/a.png')
  assert.deepEqual(reads, ['first/a.png'])
  host = 'second'
  reads.length = 0
  assert.equal((await get('a.png', second)).path, 'a.png')
  assert.equal((await get('b.png', second)).path, 'second/b.png')
  assert.equal((await get('c.png', second)).path, 'second/c.png')
  assert.deepEqual(reads, ['a.png', 'b.png', 'second/b.png', 'c.png', 'second/c.png'])
  assert.deepEqual(listings, ['first', 'second'])
})

test('only readers on the same host share a pending listing, and cancelling one leaves others live', async () => {
  const calls = []
  const pending = Promise.withResolvers()
  let listings = 0
  const client = {
    async readFile(_session, path) {
      calls.push(path)
      if (!path.includes('/')) throw Error('missing')
      return complete
    },
    async listDir() { return ++listings === 1 ? pending.promise : [directory('other')] },
  }
  const controller = new AbortController()
  const first = { cacheScope: {} }
  const cancelled = read(client, 's', 'a.png', first, { signal: controller.signal })
  const live = read(client, 's', 'b.png', first)
  await setImmediate()
  const other = read(client, 's', 'b.png', { cacheScope: {} })
  await setImmediate()
  controller.abort()
  pending.resolve([directory('local')])
  await assert.rejects(cancelled, { name: 'AbortError' })
  assert.equal((await live).path, 'local/b.png')
  assert.equal((await other).path, 'other/b.png')
  assert.equal(listings, 2)
  assert.ok(!calls.includes('local/a.png'))
})

test('cancellation stops chunks and candidate retries without evicting a known path', async () => {
  const calls = []
  const context = { workspacePath: 'root' }
  let gate
  const client = {
    async readFile(_session, path, { offset }) {
      calls.push([path, offset])
      if (gate) return gate.promise
      if (path === 'root/a.png') return complete
      throw Error('missing')
    },
    async listDir() { calls.push('list'); return [] },
  }
  await read(client, 's', 'a.png', context)
  for (const outcome of ['chunk', 'missing']) {
    calls.length = 0
    const controller = new AbortController()
    gate = Promise.withResolvers()
    const request = read(client, 's', 'a.png', context, { signal: controller.signal })
    controller.abort()
    if (outcome === 'chunk') gate.resolve({ data: 'YQ==', eof: false, bytes: 2 })
    else gate.reject(Error('missing'))
    await assert.rejects(request, { name: 'AbortError' })
    assert.deepEqual(calls, [['root/a.png', 0]])
  }
  gate = undefined
  calls.length = 0
  await read(client, 's', 'a.png', context)
  assert.deepEqual(calls, [['root/a.png', 0]])
})

// Node's type stripping does not support TSX. Exercise the actual effect cleanups
// and click handler with explicit render passes, without a browser or a DOM package.
async function previewView(file, name, props, context, openPreview) {
  const { default: ts } = await import('typescript')
  const source = readFileSync(new URL(`../src/ui/${file}.tsx`, import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX,
  } })
  const state = [], effects = []
  let slot = 0
  const modules = {
    react: {
      useMemo: create => create(),
      useRef: () => ({ current: { showModal() {}, close() {} } }),
      useState(initial) {
        const i = slot++
        if (!(i in state)) state[i] = initial
        return [state[i], value => { state[i] = value }]
      },
      useEffect(run, deps) {
        const i = slot++
        const previous = effects[i]
        if (previous && deps.every((dep, j) => dep === previous.deps[j])) return
        previous?.cleanup?.()
        effects[i] = { deps, cleanup: run() }
      },
    },
    'react/jsx-runtime': jsx,
    './file-context': {
      FilePreviewContext: { Provider: 'provider' },
      useFileContext: () => typeof context === 'function' ? context() : context,
      useFilePreview: () => ({ openPreview }),
    },
    './file-client': fileClient,
    './image-thumbnail': { imageThumbnail: async () => new Blob(['thumbnail']) },
    './icons': { IconFileText: 'i', IconX: 'i' },
  }
  const components = {}
  const load = compileFunction(outputText, ['require', 'exports', 'window', 'document', 'HTMLElement'])
  load(id => modules[id], components, globalThis, { activeElement: null }, class {})
  return {
    render() { slot = 0; return components[name](props) },
    unmount() { effects.forEach(effect => effect.cleanup?.()) },
  }
}

test('a preview closes when switching file contexts, even with matching session and workspace names', async () => {
  const first = { client: {}, sessionId: 's', workspacePath: 'work' }
  let current = first
  const view = await previewView('file-preview', 'FilePreviewProvider', {}, () => current)
  view.render().props.value.openPreview('notes.md')
  assert.equal(view.render().props.children[1].props.path, 'notes.md')
  current = { ...first, client: {} }
  assert.equal(view.render().props.children[1], null)
  current = first
  assert.equal(view.render().props.children[1], null)
  view.unmount()
})

test('clicking a sibling thumbnail reads the resolved original and closing the modal stops the next chunk', async () => {
  const calls = []
  const pending = Promise.withResolvers()
  const client = { async readFile(_session, path, { offset }) {
    calls.push([path, offset])
    return calls.length === 1 ? complete : pending.promise
  } }
  const context = { client, sessionId: 's' }
  const props = { path: 'a.png', variant: 'body', preferredPaths: ['images/a.png'] }
  let opened
  const thumbnail = await previewView('local-files', 'LocalImage', props, context, (...args) => { opened = args })
  thumbnail.render() // placeholder enters the viewport
  thumbnail.render()
  await setImmediate()
  thumbnail.render().props.onClick()
  thumbnail.unmount()
  assert.deepEqual(opened, ['images/a.png'])
  const modal = await previewView('file-preview', 'FilePreviewModal', { path: opened[0] }, context)
  modal.render()
  modal.unmount()
  pending.resolve({ data: 'YQ==', eof: false, bytes: 2 })
  await setImmediate()
  assert.deepEqual(calls, [['images/a.png', 0], ['images/a.png', 0]])
})

test('unmounting a thumbnail prevents retries when its preferred path fails late', async () => {
  const pending = Promise.withResolvers()
  const calls = []
  const client = {
    async readFile(_session, path) { calls.push(path); return pending.promise },
    async listDir() { calls.push('list'); return [] },
  }
  const view = await previewView('local-files', 'LocalImage',
    { path: 'a.png', preferredPaths: ['sibling/a.png'] }, { client, sessionId: 's' })
  view.render()
  view.render()
  view.unmount()
  pending.reject(Error('missing'))
  await setImmediate()
  assert.deepEqual(calls, ['sibling/a.png'])
})
