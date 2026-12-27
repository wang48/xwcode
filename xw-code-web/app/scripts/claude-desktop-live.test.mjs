import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { buildSessionMarkdown } from '../src/ui/export-logs.ts'

// Exercise the exact verifier shipped in the standalone file. Only the checked-in
// script is executed. All Markdown, including malformed samples, is input data.
const html = await readFile(new URL('./claude-desktop-live.html', import.meta.url), 'utf8')
const [, source] = html.match(/<script id="checks">([\s\S]*?)<\/script>/)
const { checkLog, prompts } = runInNewContext(`${source}\n({ checkLog, prompts })`)
const desktop = { phone: false, a: '03EF54', b: 'B80F1E', id: '8d167114-b63f-402e-a1e3-7396d741c121' }
const phone = { phone: true, a: '9850DE', b: 'EE2156', id: '653a1109-4171-4d23-8324-b8d040739dd1' }
const mac = { host: { name: '测试电脑', platform: 'darwin' }, workspace: { title: '项目', path: '/tmp/项目' } }
const windows = { host: { name: '测试电脑', platform: 'win32' }, workspace: { title: '项目', path: 'C:\\Test Project\\项目' } }
const marker = '- 桌面关联：Claude Desktop · Code'

function sample(run, turns, machine = mac) {
  const { a, b, id } = run
  const replies = ['OK', a, `${b}:${a}`]
  return {
    ...machine,
    session: { title: '同名会话', backend: 'claude', sessionId: `claude:${id}`, claudeDesktop: !(run.phone || run.xw) || turns === 3 },
    messages: prompts(a, b).slice(0, turns).flatMap((text, i) => [
      { role: 'user', text }, { role: 'assistant', text: replies[i] },
    ]),
  }
}

test('Markdown marks only an explicitly linked Claude session', () => {
  const input = sample(desktop, 1)
  assert.equal(buildSessionMarkdown(input).split('\n')[6], marker)
  for (const [backend, claudeDesktop] of [['claude', undefined], ['claude', false], ['claude', 'true'], ['codex', true], ['harness', true]]) {
    const session = { ...input.session, backend, claudeDesktop }
    assert.ok(!buildSessionMarkdown({ ...input, session }).includes(marker))
  }
})

for (const machine of [mac, windows]) test(`both directions compare independent XW exports on ${machine.host.platform}`, () => {
  let other
  for (const run of [desktop, phone]) {
    const first = buildSessionMarkdown(sample(run, 1, machine))
    const initial = checkLog('\uFEFF' + first.replaceAll('\n', '\r\n'), run, other)
    assert.equal(initial.id, run.id)
    const last = sample(run, 3, machine)
    last.session.title = '更名不影响会话标识'
    assert.deepEqual(checkLog(buildSessionMarkdown(last), { ...run, initial }, other), initial)
    other = initial
  }
})

test('the first export must match the direction and contain a native ID and an absolute project path', () => {
  const input = sample(desktop, 1)
  const text = buildSessionMarkdown(input)
  for (const invalid of [text.replace('claude:', 'codex:'), text.replace('claude:', 'claude:local_'),
    text.replace(desktop.id, 'short'), text.replace(marker + '\n', ''), text.replace(mac.workspace.path, 'relative'),
    buildSessionMarkdown({ ...input, workspace: undefined }), buildSessionMarkdown({ ...input, host: undefined }),
    text.replace(/- 导出时间：.*/, '- 导出时间：'), text.replace('# 同名会话', '# ')]) {
    assert.throws(() => checkLog(invalid, desktop))
  }
  const mobile = buildSessionMarkdown(sample(phone, 1))
  assert.throws(() => checkLog(mobile.replace('\n\n## 用户', `\n${marker}\n\n## 用户`), phone), /先在手机新建/)
  const other = checkLog(text, desktop)
  assert.throws(() => checkLog(mobile.replace(phone.id, desktop.id.toUpperCase()), phone, other), /另一方向/)
  assert.throws(() => checkLog(mobile.replace('测试电脑', '其他电脑'), phone, other), /电脑或工作区/)
})

test('a different UUID, host, platform or worktree, or a missing Desktop association fails the final check', () => {
  for (const run of [desktop, phone]) {
    const initial = checkLog(buildSessionMarkdown(sample(run, 1)), run)
    const text = buildSessionMarkdown(sample(run, 3))
    for (const invalid of [text.replace(run.id, (run === desktop ? phone : desktop).id), text.replace(marker + '\n', ''),
      text.replace('测试电脑', '电脑二'), text.replace('darwin', 'win32'), text.replace('/tmp/项目', '/tmp/工作树/项目')]) {
      assert.throws(() => checkLog(invalid, { ...run, initial }))
    }
  }
})

test('the checker rejects missing, repeated, reordered, incorrect and non-text exchanges', () => {
  const initial = checkLog(buildSessionMarkdown(sample(desktop, 1)), desktop)
  const input = sample(desktop, 3)
  const rows = input.messages
  assert.ok(!rows[2].text.includes(desktop.a) && !rows[4].text.includes(desktop.a) && !rows[4].text.includes(desktop.b))
  for (const messages of [rows.slice(0, -1), [...rows, ...rows.slice(-2)], [...rows.slice(2), ...rows.slice(0, 2)],
    [...rows.slice(0, -1), { role: 'assistant', text: `${desktop.a}:${desktop.b}` }],
    [rows[0], { ...rows[1], reasoning: '额外内容' }, ...rows.slice(2)], [...rows, { role: 'tool', text: '工具输出' }]]) {
    const log = buildSessionMarkdown({ ...input, messages })
    assert.throws(() => checkLog(log, { ...desktop, initial }), /问答|思考|工具/)
  }
})

// Run both inline scripts against the page's own controls. Exercise event handlers
// with synthetic files and derive the codes only from the currently shown prompt.
function openPage() {
  const ui = {}
  for (const [, id, textContent] of html.matchAll(/ id="(\w+)"[^>]*>([^<]*)/g)) {
    ui[id] = {
      textContent, value: '',
      setAttribute(name, value) { this[name] = value },
      focus() { document.activeElement = this },
      click() { if (!this.disabled) return this.onclick?.() },
    }
  }
  const document = { getElementById: id => ui[id] }
  let token = 0xABC000
  const context = { document, confirm: () => true, crypto: { getRandomValues(array) { array[0] = ++token * 256; return array } } }
  const [, interactions] = html.match(/<script>([\s\S]*?)<\/script>/)
  runInNewContext(`${source}\n${interactions}`, context)
  function select(file) {
    ui.file.files = [file]
    return ui.file.onchange()
  }
  function load(text) {
    return select({ name: '日志.md', size: Buffer.byteLength(text), text: async () => text })
  }
  const code = () => ui.prompt.textContent.match(/[A-F0-9]{6}/)[0]
  return { ui, context, select, load, code }
}

const exported = (run, turns, machine) => buildSessionMarkdown(sample(run, turns, machine))

test('default two-window flow requires the reply in the original Code window before round three', async () => {
  const { ui, context, load, code } = openPage()
  assert.equal(ui.dual['aria-pressed'], 'true')
  assert.match(ui.route.textContent, /XW Code 桌面端.*无需手机/)
  assert.match(ui.instruction.textContent, /切换电脑.*ⓘ.*管理.*可文字续聊.*无需 ACP.*可使用工具.*仅查看/)
  assert.match(ui.action.textContent, /原项目.*「桌面端」.*第一轮.*下载日志/)
  const run = { ...desktop, a: code() }
  await load(exported(run, 1))
  run.b = code()
  assert.notEqual(run.a, run.b)
  assert.equal(ui.prompt.textContent, prompts(run.a, run.b)[1])
  assert.equal(context.document.activeElement, ui.title)
  assert.equal(ui.answer.hidden, false)
  assert.equal(ui.pick.hidden, true)
  assert.match(ui.action.textContent, /交还 Claude 输入.*官方 Code 原会话.*第二轮.*回复代号/)
  ui.code.value = run.b
  ui.next.click()
  assert.match(ui.status.textContent, /不符.*不要重发/)
  ui.code.value = run.a
  ui.code.onkeydown({ key: 'Enter', isComposing: true })
  assert.equal(ui.answer.hidden, false)
  ui.code.onkeydown({ key: 'Enter' })
  assert.equal(ui.answer.hidden, true)
  assert.equal(ui.prompt.textContent, prompts(run.a, run.b)[2])
  assert.match(ui.title.textContent, /仅在原 Code 窗口/)
  assert.match(ui.action.textContent, /未退出.*选中原会话.*第三轮.*下载日志/)
  await load(exported(run, 3, windows))
  assert.match(ui.status.textContent, /工作区不同/)
  await load(exported(run, 3))
  assert.match(ui.title.textContent, /两份日志一致/)
  assert.match(ui.instruction.textContent, /不能证明.*窗口.*脱敏/)
  assert.equal(ui.sample.hidden, true)
  assert.equal(ui.pick.hidden, true)
  assert.equal(ui.answer.hidden, true)
  assert.match(ui.dual.textContent, /一致/)
  context.confirm = () => false
  ui.reset.click()
  assert.equal(ui.sample.hidden, true)
  context.confirm = () => true
  ui.reset.click()
  assert.notEqual(code(), run.a)
  assert.equal(ui.pick.hidden, false)
  assert.doesNotMatch(ui.dual.textContent, /一致/)
})

test('ACP desktop start checks the change of association and keeps independent codes, project and progress', async () => {
  const { ui, load, code } = openPage()
  const original = { ...desktop, a: code() }
  await load(exported(original, 1))
  const second = code()
  ui.code.value = original.a
  ui.xw.click()
  const run = { ...desktop, xw: true, a: code() }
  assert.match(ui.instruction.textContent, /ACP.*可使用工具/)
  await load(exported({ ...run, xw: false }, 1, windows))
  assert.match(ui.status.textContent, /先在 XW Code 桌面端/)
  await load(exported(run, 1, windows))
  run.b = code()
  assert.match(ui.instruction.textContent, /在 Claude 桌面端继续/)
  assert.equal(ui.code.value, '')
  ui.code.value = run.a
  ui.next.click()
  const full = exported(run, 3, windows)
  await load(full.replace(marker + '\n', ''))
  assert.match(ui.status.textContent, /桌面关联/)
  await load(full)
  assert.match(ui.xw.textContent, /一致/)
  ui.dual.click()
  assert.equal(code(), second)
  assert.equal(ui.code.value, original.a)
  ui.reset.click()
  assert.equal(ui.code.value, '')
  assert.match(ui.xw.textContent, /一致/)
})

test('only the two phone directions constrain each other, in either order', async () => {
  for (const [firstKey, secondKey] of [['phone', 'desktop'], ['desktop', 'phone']]) {
    const { ui, load, code } = openPage()
    await load(exported({ ...desktop, a: code() }, 1, windows))
    ui[firstKey].click()
    const first = { phone: firstKey === 'phone', a: code(), id: desktop.id }
    await load(exported(first, 1))
    first.b = code()
    ui[secondKey].click()
    const second = { phone: !first.phone, a: code(), id: phone.id }
    await load(exported({ ...second, id: first.id }, 1))
    assert.match(ui.status.textContent, /另一方向/)
    await load(exported(second, 1, windows))
    assert.match(ui.status.textContent, /工作区不同/)
    await load(exported(second, 1))
    second.b = code()
    for (const [key, run] of [[secondKey, second], [firstKey, first]]) {
      ui[key].click()
      ui.code.value = run.a
      ui.next.click()
      await load(exported(run, 3))
      assert.match(ui[key].textContent, /一致/)
    }
    assert.match(ui.title.textContent, /手机两个方向的日志都一致/)
    ui[secondKey].click()
    ui.reset.click()
    ui[firstKey].click()
    assert.match(ui.title.textContent, /两份日志一致/)
    assert.match(ui.action.textContent, /同一项目/)
  }
})

test('a late read cannot advance a revisited mode or interfere with a fresh read after a reset', async () => {
  const { ui, select, code } = openPage()
  const text = exported({ ...desktop, a: code() }, 1)
  const stale = Promise.withResolvers()
  const pending = select({ name: '日志.md', size: 1000, text: () => stale.promise })
  assert.equal(ui.pick.disabled, true)
  ui.phone.click()
  ui.dual.click()
  const current = Promise.withResolvers()
  const reading = select({ name: '日志.md', size: 1000, text: () => current.promise })
  stale.resolve(text)
  await pending
  assert.equal(ui.pick.disabled, true)
  assert.equal(ui.answer.hidden, true)
  ui.reset.click()
  current.reject(Error('stale read'))
  await reading
  assert.equal(ui.status.textContent, '')
  assert.equal(ui.pick.disabled, false)
  assert.equal(ui.answer.hidden, true)
})

test('local-only page rejects wrong extensions and files above 64 KiB before reading', async () => {
  assert.ok(html.includes(`content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"`))
  const { ui, select, load, code } = openPage()
  let reads = 0
  for (const [name, size] of [['日志.md', 65537], ['日志.md.txt', 200]]) {
    await select({ name, size, text() { reads++ } })
    assert.match(ui.status.textContent, /64 KiB/)
  }
  assert.equal(reads, 0)
  const text = exported({ ...desktop, a: code() }, 1)
  await load(text + ' '.repeat(65536 - Buffer.byteLength(text)))
  assert.equal(ui.answer.hidden, false)
})
