import assert from 'node:assert/strict'

// On the reporter's iPhone WebKit scrolled the fixed shell with the document.
// A transformed containing block reproduces those rects and real hit tests in Chrome.
async function verifyRootKeyboardPan(page, resize, input) {
  await page.$eval(input, el => el.blur())
  await page.waitForFunction(() => !document.documentElement.hasAttribute('data-keyboard-open'))
  // Reopen before the resize frame has observed the full, unfocused layout.
  await page.evaluate(selector => {
    const reopen = () => {
      if (innerHeight !== 793) return
      window.removeEventListener('resize', reopen)
      const history = document.querySelector('.chat-scroll')
      history.scrollTop = history.scrollHeight
      document.querySelector(selector).focus()
    }
    window.addEventListener('resize', reopen)
  }, input)
  await resize(793)
  await page.waitForFunction(selector => innerHeight === 793 && document.activeElement === document.querySelector(selector) &&
    !document.documentElement.hasAttribute('data-keyboard-open'), {}, input)
  const nativeScrollTo = await page.evaluateHandle(() => window.scrollTo)
  const originalStyle = await page.evaluate(() => {
    const style = document.body.getAttribute('style')
    Object.assign(document.body.style, { position: 'relative', transform: 'translateZ(0)', minHeight: '793px' })
    for (const key of ['offsetTop', 'pageTop']) {
      Object.defineProperty(visualViewport, key, { configurable: true, get: () => window.scrollY })
    }
    return style
  })
  const snapshot = () => page.evaluate(input => {
    const editor = document.querySelector(input)
    const answer = document.querySelector('[data-message-id="ime-short"]').closest('.msg-group')
    const history = document.querySelector('.chat-scroll')
    const shell = document.querySelector('.shell').getBoundingClientRect()
    const hit = element => {
      const r = element.getBoundingClientRect()
      const x = r.left + r.width / 2
      const y = r.top + r.height / 2
      return y >= 0 && y < innerHeight && element.contains(document.elementFromPoint(x, y))
    }
    return { rootY: window.scrollY, bodyTop: document.body.getBoundingClientRect().top,
      top: shell.top, bottom: shell.bottom, editorHit: hit(editor), shareHit: hit(answer.querySelector('[aria-label="分享回复"]')),
      focused: document.activeElement === editor, historyY: history.scrollTop,
      fromBottom: history.scrollHeight - history.scrollTop - history.clientHeight }
  }, input)
  const paint = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  try {
    for (const readingHistory of [false, true]) {
      if (readingHistory) await page.$eval('.chat-scroll', el => { el.scrollTop = 60 })
      await page.focus(input)
      await resize(351)
      await page.waitForFunction(() => visualViewport.height === 351 && document.documentElement.hasAttribute('data-keyboard-open'))
      const trace = await page.evaluate(blockReset => {
        window.scrollTo(0, 442)
        if (blockReset) window.scrollTo = () => {}
        const sample = { scrollY, offset: visualViewport.offsetTop, pageTop: visualViewport.pageTop,
          bodyTop: document.body.getBoundingClientRect().top, height: visualViewport.height }
        visualViewport.dispatchEvent(new Event('scroll'))
        return sample
      }, readingHistory)
      assert.deepEqual(trace, { scrollY: 442, offset: 442, pageTop: 442, bodyTop: -442, height: 351 })
      await paint()
      const opened = await snapshot()
      assert.ok(opened.focused && opened.editorHit && Math.abs(opened.top) <= 1 && Math.abs(opened.bottom - 351) <= 1,
        'Root pan hid the keyboard layout: ' + JSON.stringify(opened))
      if (readingHistory) {
        assert.equal(opened.rootY, 442, JSON.stringify(opened))
        // WebKit can retain its pan and send more viewport events. The
        // measured correction must remain stable across successive frames.
        for (const eventType of ['scroll', 'resize']) {
          await page.evaluate(type => visualViewport.dispatchEvent(new Event(type)), eventType)
          await paint()
          const latest = await snapshot()
          assert.ok(latest.rootY === 442 && Math.abs(latest.top) <= 1 && Math.abs(latest.bottom - 351) <= 1 &&
            latest.focused && latest.editorHit && Math.abs(latest.historyY - 60) <= 2,
            'Repeated ' + eventType + ' displaced the editor: ' + JSON.stringify(latest))
        }
      } else assert.ok(opened.shareHit && opened.fromBottom <= 2, JSON.stringify(opened))
      if (readingHistory) {
        // WKWebView after foregrounding can keep a 233px pan while its
        // layout height (611) still exceeds the visual height (447).
        await resize(611)
        // Chrome can still clamp scrollTop to the previous 793px document
        // for one frame. Establish the fixture's full scroll range first.
        await page.evaluate(() => { document.body.style.minHeight = '844px' })
        await page.waitForFunction(() => innerHeight === 611 && document.scrollingElement.scrollHeight >= 844)
        await page.evaluate(() => {
          Object.defineProperty(visualViewport, 'height', { configurable: true, value: 447 })
          document.scrollingElement.scrollTop = 233
          visualViewport.dispatchEvent(new Event('resize'))
        })
        await paint()
        const partial = await snapshot()
        assert.ok(partial.rootY === 233 && Math.abs(partial.top) <= 1 && Math.abs(partial.bottom - 447) <= 1 &&
          partial.focused && partial.editorHit && Math.abs(partial.historyY - 60) <= 2, JSON.stringify(partial))
        await page.evaluate(() => {
          delete visualViewport.height
          document.body.style.minHeight = '793px'
        })
      }
      // The iOS Done control can dismiss the keyboard while the field retains focus.
      await resize(793)
      await page.waitForFunction(() => visualViewport.height === 793 && !document.documentElement.hasAttribute('data-keyboard-open'))
      await paint()
      const closed = await snapshot()
      assert.ok(closed.focused && closed.editorHit && Math.abs(closed.top) <= 1 && Math.abs(closed.bottom - 793) <= 1,
        'Shell did not return to the reading layout: ' + JSON.stringify(closed))
      if (readingHistory) assert.ok(Math.abs(closed.historyY - 60) <= 2, JSON.stringify(closed))
      else assert.ok(closed.shareHit && closed.fromBottom <= 2, JSON.stringify(closed))
      if (readingHistory) await page.evaluate(scrollTo => { window.scrollTo = scrollTo }, nativeScrollTo)
      await page.$eval(input, el => el.blur())
    }
  } finally {
    await page.evaluate((style, scrollTo) => {
      window.scrollTo = scrollTo
      for (const key of ['offsetTop', 'pageTop', 'height']) delete visualViewport[key]
      if (style === null) document.body.removeAttribute('style')
      else document.body.setAttribute('style', style)
      window.scrollTo(0, 0)
      visualViewport.dispatchEvent(new Event('resize'))
    }, originalStyle, nativeScrollTo)
    await nativeScrollTo.dispose()
  }
}

// Emulate a Home Screen viewport whose layout and visual heights shrink
// together, while iOS continues to report its full home-indicator inset.
export async function verifyMobileKeyboard(page) {
  const cdp = await page.createCDPSession()
  const input = '[data-testid=composer-input]'
  const resize = height => cdp.send('Emulation.setDeviceMetricsOverride', {
    mobile: true, width: 393, height, deviceScaleFactor: 2, screenWidth: 393, screenHeight: 852,
    screenOrientation: { type: 'portraitPrimary', angle: 0 },
  })
  const geometry = () => page.evaluate(() => {
    const answer = document.querySelector('[data-message-id="ime-short"]')
    const actions = answer.closest('.msg-group').querySelector('.message-actions')
    const composer = document.querySelector('.composer').getBoundingClientRect()
    const scroller = document.querySelector('.chat-scroll')
    return {
      bottomGap: visualViewport.offsetTop + visualViewport.height - composer.bottom,
      replyGap: actions.querySelector('button').getBoundingClientRect().top - answer.getBoundingClientRect().bottom,
      target: actions.querySelector('button').getBoundingClientRect().height,
      fromBottom: scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight,
    }
  })
  try {
    await resize(852)
    await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 59, bottom: 34 } })
    await page.waitForFunction(() => innerWidth === 393 && innerHeight === 852 && visualViewport.height === 852)
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'standalone', { configurable: true, value: true })
      document.documentElement.setAttribute('data-ios-standalone', '')
      const sessionId = 'codex:review-1'
      const messages = [
        { id:'ime-history', role:'assistant', text:'前文。\n\n'.repeat(36) },
        { id:'ime-user', role:'user', text:'测试，回复 1' },
        { id:'ime-short', role:'assistant', text:'1', assistantPhase:'final_answer' },
      ]
      window.__dshClient.history = async () => messages
      window.__dshClient.emit({type:'session/observed', sessionId, state:'idle'})
      window.__dshClient.emit({type:'session/transcript', sessionId, messages, awaitingSync:false})
    })
    await page.waitForSelector('[data-message-id="ime-short"]')
    const dockInViewport = () => Math.abs(document.querySelector('.composer-dock').getBoundingClientRect().bottom -
      visualViewport.offsetTop - visualViewport.height) <= 1
    await page.waitForFunction(dockInViewport)
    await page.$eval('.chat-scroll', el => { el.scrollTop = el.scrollHeight })
    await page.waitForFunction(() => {
      const el = document.querySelector('.chat-scroll')
      return el.scrollHeight - el.scrollTop - el.clientHeight <= 1
    })
    const reading = await geometry()
    assert.ok(reading.bottomGap >= 34 && reading.fromBottom <= 1, JSON.stringify(reading))
    // The fixture changes orientation metrics before opening the keyboard.
    // Let the resize paint and record the resting viewport before taking focus.
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    await page.focus(input)
    await resize(413)
    await page.waitForFunction(() => document.documentElement.hasAttribute('data-keyboard-open') &&
      Math.abs(document.querySelector('.shell').getBoundingClientRect().bottom - visualViewport.height) < 1 &&
      getComputedStyle(document.querySelector('.composer-dock')).paddingBottom === '4px')
    // Scroll-follow runs in ResizeObserver, after the frame's layout. Measure
    // the painted result, even if CDP observed the new shell size before that callback.
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    const typing = await geometry()
    assert.ok(typing.bottomGap >= 0 && typing.bottomGap <= 5, JSON.stringify(typing))
    assert.ok(typing.replyGap >= 0 && typing.replyGap <= 5 && typing.target >= 44, JSON.stringify(typing))
    assert.ok(typing.fromBottom <= 2, 'Latest reply moved out of view: ' + JSON.stringify(typing))
    // Keep the actual browser viewport at 393 × 413. During the iOS keyboard
    // animation individual VisualViewport properties can report an older frame.
    const report = await page.evaluate(async input => {
      const screenHeight = window.innerHeight
      const layoutHeightDescriptor = Object.getOwnPropertyDescriptor(window, 'innerHeight')
      const paint = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      const frame = async overrides => {
        for (const key of ['pageTop', 'offsetTop', 'height']) delete visualViewport[key]
        for (const [key, value] of Object.entries(overrides)) {
          Object.defineProperty(visualViewport, key, { configurable: true, value })
        }
        visualViewport.dispatchEvent(new Event('resize'))
        await paint()
      }
      const center = element => {
        const box = element.getBoundingClientRect()
        const x = Math.floor(box.left + box.width / 2)
        const y = Math.floor(box.top + box.height / 2)
        return { y, hit: box.height > 0 && y >= 0 && y < screenHeight && element.contains(document.elementFromPoint(x, y)) }
      }
      const cases = []
      const probe = label => {
        const answer = document.querySelector('[data-message-id="ime-short"]').closest('.msg-group')
        cases.push({ label, input: center(document.querySelector(input)),
          share: center(answer.querySelector('[aria-label="分享回复"]')) })
      }
      const spacer = document.createElement('div')
      try {
        for (const overrides of [{ pageTop: 600 }, { offsetTop: 700 }, { height: 1 }]) {
          await frame(overrides)
          probe(overrides)
          await frame({})
        }
        // The visual viewport can shrink while the layout still reports the
        // full display height. Keep the real hit-test area at 393 × 413.
        if (window.scrollY !== 0 || screenHeight !== 413) throw new Error('Expected an unscrolled 413px viewport')
        try {
          Object.defineProperty(window, 'innerHeight', { configurable: true, value: 852 })
          for (const offsets of [{ offsetTop: 439, pageTop: 0 }, { offsetTop: 0, pageTop: 700 }]) {
            await frame(offsets)
            probe({ layoutHeight: 852, ...offsets })
            await frame({})
          }
          // An invalid frame must recover even if the previous report was
          // nonzero but too short to fit both the editor and the reply.
          for (const height of [97, 0]) {
            await frame({ height })
            probe({ layoutHeight: 852, height })
          }
        } finally {
          if (layoutHeightDescriptor) Object.defineProperty(window, 'innerHeight', layoutHeightDescriptor)
          else delete window.innerHeight
          await frame({})
        }
        // Exercise an actual document scroll as well as stale API readings.
        // iOS may pan the root on focus even though only the history should scroll.
        spacer.style.cssText = 'position:absolute;top:1200px;width:1px;height:1px;pointer-events:none'
        document.body.append(spacer)
        window.scrollTo(0, 420)
        await paint()
        if (window.scrollY < 400) throw new Error('Fixture did not scroll the document')
        probe('root scrolled to expose the caret')
      } finally {
        window.scrollTo(0, 0)
        spacer.remove()
        await frame({})
      }
      return cases
    }, input)
    assert.ok(report.every(sample => sample.input.hit && sample.share.hit),
      'Keyboard frame made the editor or reply actions unreachable: ' + JSON.stringify(report))
    // A phonetic keyboard can change its candidate row without losing focus.
    // Compose at the end of the existing draft while the candidate row resizes.
    const draft = await page.$eval(input, el => {
      el.setSelectionRange(el.value.length, el.value.length)
      return el.value
    })
    const composingText = draft + 'bao'
    const committedText = draft + '保留这条草稿'
    await cdp.send('Input.imeSetComposition', { text: 'bao', selectionStart: 3, selectionEnd: 3 })
    await page.waitForFunction((selector, expected) => document.querySelector(selector).value === expected, {}, input, composingText)
    await resize(368)
    await page.waitForFunction(() => visualViewport.height === 368 && document.querySelector('.shell').offsetHeight === 368)
    assert.equal(await page.evaluate(selector => document.activeElement === document.querySelector(selector), input), true)
    const composing = await geometry()
    assert.ok(composing.bottomGap >= 0 && composing.bottomGap <= 5 && composing.fromBottom <= 2, JSON.stringify(composing))
    await page.$eval(input, el => el.dispatchEvent(new KeyboardEvent('keydown', {
      key:'Enter', isComposing:true, bubbles:true, cancelable:true,
    })))
    assert.equal(await page.$eval(input, el => el.value), composingText)
    await cdp.send('Input.insertText', { text: '保留这条草稿' })
    assert.equal(await page.$eval(input, el => el.value), committedText)
    // Dismissing the keyboard while focus stays on the field must restore
    // both the reading layout and the home-indicator inset.
    await resize(852)
    await page.waitForFunction(() => !document.documentElement.hasAttribute('data-keyboard-open') &&
      Math.abs(document.querySelector('.shell').getBoundingClientRect().bottom - visualViewport.height) < 1)
    await page.waitForFunction(dockInViewport)
    const restored = await geometry()
    assert.equal(restored.bottomGap, reading.bottomGap)
    assert.equal(restored.replyGap, reading.replyGap)
    assert.equal(await page.$eval(input, el => el.value), committedText)
    // Reproduce a resize in the same task as focus, before the queued scroll
    // event can tell React the reader has left the end of the conversation.
    const race = await page.evaluate(async selector => {
      const field = document.querySelector(selector)
      const history = document.querySelector('.chat-scroll')
      const paint = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      field.blur()
      await paint()
      const height = history.clientHeight
      const maxHeight = history.style.maxHeight
      try {
        history.scrollTop = 60
        field.focus()
        history.style.maxHeight = (height - 120) + 'px'
        await paint()
        return { shrank: history.clientHeight < height, top: history.scrollTop,
          jump: !!document.querySelector('.scroll-bottom-btn') }
      } finally {
        history.style.maxHeight = maxHeight
        field.blur()
        history.scrollTop = history.scrollHeight
        await paint()
      }
    }, input)
    assert.ok(race.shrank && race.jump && Math.abs(race.top - 60) <= 2, JSON.stringify(race))
    await page.$eval(input, el => el.blur())
    await page.$eval('.chat-scroll', el => { el.scrollTop = 60 })
    await page.focus(input)
    await resize(413)
    await page.waitForFunction(() => document.documentElement.hasAttribute('data-keyboard-open'))
    await page.waitForFunction(dockInViewport)
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    const readingPosition = await page.$eval('.chat-scroll', el => el.scrollTop)
    assert.ok(Math.abs(readingPosition - 60) <= 2, 'Keyboard moved the history reader: ' + readingPosition)
    await verifyRootKeyboardPan(page, resize, input)
    // Rotate with a Chinese candidate bar and keyboard accessory row. The
    // layout stays 844 × 390 even though only the top 98px are touchable.
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      mobile: true, width: 844, height: 390, deviceScaleFactor: 2, screenWidth: 844, screenHeight: 390,
      screenOrientation: { type: 'landscapePrimary', angle: 90 },
    })
    await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 0, bottom: 21, left: 47, right: 47 } })
    await page.focus(input)
    await page.evaluate(() => {
      Object.defineProperty(visualViewport, 'height', { configurable: true, value: 98 })
      visualViewport.dispatchEvent(new Event('resize'))
    })
    await page.waitForFunction(() => document.querySelector('.shell').offsetHeight === 98)
    const touch = await page.evaluate(() => ['#composer-input', '.composer .send-btn'].map(selector => {
      const el = document.querySelector(selector)
      const r = el.getBoundingClientRect()
      return { top: r.top, bottom: r.bottom, left: r.left, right: r.right,
        hit: el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)) }
    }))
    assert.ok(touch.every(r => r.hit && r.top >= 0 && r.bottom <= 98 && r.left >= 47 && r.right <= 797), JSON.stringify(touch))
    // WebKit blurs before dispatching click. The button must not jump away
    // from the finger synchronously when the editor loses focus.
    const stillHit = await page.evaluate(rect => {
      document.activeElement.blur()
      const hit = document.elementFromPoint((rect.left + rect.right) / 2, (rect.bottom + rect.top) / 2)
      return !!hit?.closest('.send-btn')
    }, touch[1])
    assert.ok(stillHit, 'Send moved before the click was delivered')
    await page.evaluate(() => {
      delete visualViewport.height
      visualViewport.dispatchEvent(new Event('resize'))
    })
    await page.waitForFunction(() => !document.documentElement.hasAttribute('data-keyboard-open') &&
      document.querySelector('.topbar-wrap').offsetHeight > 0)
    assert.equal(await page.$eval(input, el => el.value), committedText)
    console.log('  iPhone PWA viewport, gaps in CSS px:', { reading, typing, restored })
  } finally {
    await page.evaluate(() => {
      delete visualViewport.height
      delete navigator.standalone
      document.documentElement.removeAttribute('data-ios-standalone')
      document.activeElement.blur()
    })
    await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: {} })
    await cdp.detach()
  }
}
