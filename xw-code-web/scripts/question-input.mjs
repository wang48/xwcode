import assert from 'node:assert/strict'

function installQuestions(asyncForm, sessionId, id) {
  const client = window.__dshClient
  const title = '要继续吗？'
  const options = ['是', '否', 'shi']
  window.replies = []
  if (asyncForm) {
    client.history = async () => [{
      id: 'question', role: 'assistant', text: title, createdAt: 1,
      codexAsyncQuestions: [{ id, title, options }],
    }]
    client.codexQueue = async () => ({ supported: true, items: [] })
    client.submitCodexInput = async (_, text) => {
      window.replies.push(JSON.parse(text.split('\n')[1]))
      return 'submitted'
    }
  } else {
    const request = { handle: 'ask', canAnswer: true, questions: [{
      id, question: title, isOther: true, isSecret: false, options: options.map(label => ({ label })),
    }] }
    client.codexQuestion = session => session === sessionId ? request : undefined
    client.answerCodexQuestion = async (_, handle, answers) => { window.replies.push(answers) }
  }
}

export async function verifyQuestionInput(browser, prepare, row) {
  const sessionId = 'codex:review-1'
  for (const asyncForm of [false, true]) {
    const id = asyncForm ? JSON.stringify(['request_user_input_async', 'call_1', 0]) : 'confirm'
    const { ctx, page, root } = await prepare(browser, !asyncForm, 'ready', false, installQuestions, asyncForm, sessionId, id)
    try {
      await page.click(row(root, 'Codex', sessionId))
      const form = asyncForm ? 'form[aria-label="Codex 异步提问"]' : 'form[aria-label="Codex 提问"]'
      const input = form + (asyncForm ? ' textarea' : ' input[type=text]')
      const submit = form + ' button[type=submit]'
      const state = () => page.$eval(input, el => {
        if (document.querySelectorAll('form.codex-questions').length !== 1) throw new Error('Duplicate question forms')
        return [el.value, !!el.form.querySelector('input:checked')]
      })
      await page.waitForSelector(input, { visible: true })

      await page.type(input, '是')
      assert.deepEqual(await state(), ['是', false], 'Typing an option label must keep the caret in custom text')
      await page.click(form + ' input[type=radio]')
      assert.deepEqual(await state(), ['', true], 'Only an explicit selection should switch to radio mode')
      await page.waitForSelector(submit + ':enabled')

      // Both the phonetic input and its committed character match option labels.
      await page.focus(input)
      const cdp = await page.createCDPSession()
      await cdp.send('Input.imeSetComposition', { text: 'shi', selectionStart: 3, selectionEnd: 3 })
      assert.deepEqual(await state(), ['shi', false])
      assert.equal(await page.$eval(submit, button => button.disabled), true)
      await page.$eval(input, el => el.form.requestSubmit())
      assert.deepEqual(await page.evaluate(() => window.replies), [], 'Never submit an unconfirmed IME candidate')
      await cdp.send('Input.insertText', { text: '是' })
      assert.deepEqual(await state(), ['是', false])
      await page.keyboard.sendCharacter('的')
      assert.deepEqual(await state(), ['是的', false])
      await page.waitForSelector(submit + ':enabled')
      await page.click(submit)
      assert.deepEqual(await page.evaluate(() => window.replies), [[asyncForm
        ? { questionItemId: id, question: '要继续吗？', answer: '是的' }
        : { id, value: '是的' }]])
    } finally { await ctx.close() }
  }
}
