import path from 'node:path'

// A 3 × 2 RGB image used only in isolated, loopback verification.
export const photoBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAIAAAASFvFNAAAAFElEQVR4nGNU9shkAAMmCMXAwAAADt4A2AMtcXMAAAAASUVORK5CYII='
export const photoReply = 'REMOTE_PHOTO_RECEIVED'

export function modelReceivedPhoto(messages) {
  if (!Array.isArray(messages)) return false
  const lastUser = messages.findLast(message => message?.role === 'user')
  return Array.isArray(lastUser?.content) && lastUser.content.some(block =>
    (block.type === 'input_image' && block.image_url === 'data:image/png;base64,' + photoBase64)
    || (block.type === 'image' && block.source?.media_type === 'image/png' && block.source.data === photoBase64))
}

export async function chooseFixturePhoto(cdp) {
  const file = path.join(path.dirname(process.env.CODEX_HOME), 'gallery-photo.png')
  const {root} = await cdp.send('DOM.getDocument')
  const {nodeId} = await cdp.send('DOM.querySelector', {nodeId:root.nodeId, selector:'[data-testid=composer-image-input]'})
  await cdp.send('DOM.setFileInputFiles', {nodeId, files:[file]})
  await cdp.waitFor("document.querySelector('[data-testid=composer-image-preview]')?.naturalWidth === 3", 5000, 'selected photo preview')
}

export async function verifyMobileImage(cdp, sessionId) {
  const selector = testId => `[data-testid="${testId}"]`
  const element = testId => 'document.querySelector(' + JSON.stringify(selector(testId)) + ')'
  const click = testId => cdp.evaluate(element(testId) + '.click()')
  await cdp.send('Emulation.setDeviceMetricsOverride', {width:390, height:844, deviceScaleFactor:2, mobile:true})
  try {
    await cdp.send('Page.bringToFront')
    await cdp.waitFor(element('composer-plus') + '?.checkVisibility()', 5000, 'mobile composer')
    await click('composer-plus')
    await cdp.waitFor(element('attach-image') + '?.checkVisibility()', 5000, 'mobile photo menu')
    await cdp.send('Page.setInterceptFileChooserDialog', {enabled:true})
    try {
      await click('attach-image')
      await chooseFixturePhoto(cdp)
    } finally {
      await cdp.send('Page.setInterceptFileChooserDialog', {enabled:false})
    }
    // An attached photo and the keyboard can leave little room above the card.
    await click('composer-model')
    await cdp.send('Emulation.setDeviceMetricsOverride', {width:320, height:430, deviceScaleFactor:2, mobile:true})
    await cdp.waitFor(`(() => {
      const menu = document.querySelector('.composer-pop[data-kind=models]')
      const close = menu?.querySelector('.pop-close')
      if (!close) return false
      const bounds = menu.getBoundingClientRect(), button = close.getBoundingClientRect()
      return bounds.top >= Math.max(visualViewport.offsetTop, document.querySelector('.chat-area').getBoundingClientRect().top)
        && bounds.bottom <= visualViewport.offsetTop + visualViewport.height
        && close.contains(document.elementFromPoint(button.x + button.width / 2, button.y + button.height / 2))
    })()`, 5000, 'short phone model menu and Close button remain reachable with an attached photo')
    await cdp.evaluate("document.querySelector('.composer-pop[data-kind=models] .pop-close').click()")
    await cdp.send('Emulation.setDeviceMetricsOverride', {width:390, height:844, deviceScaleFactor:2, mobile:true})
    await cdp.waitFor(element('composer-send') + '?.matches(":enabled") && ' + element('composer-input') + '.value === ""', 5000, 'image-only send')
    await click('composer-send')
    try {
      await cdp.waitFor(`[...document.querySelectorAll('[data-role=assistant]')].some(row => row.textContent.includes('${photoReply}'))`, 30000, 'model acknowledged photo bytes')
    } catch (error) {
      const state = await cdp.evaluate(`({
        previews: document.querySelectorAll('[data-testid=composer-image-preview]').length,
        sentImages: document.querySelectorAll('[data-role=user] img').length,
        feedback: [...document.querySelectorAll('.composer [role=alert], .composer-error')].map(el => el.textContent.slice(0, 150))
      })`)
      throw new Error(error.message + ' ' + JSON.stringify(state))
    }
    const sentPhoto = "[...document.querySelectorAll('[data-role=user]')].at(-1)?.querySelector('.user-attachment')"
    try {
      await cdp.waitFor('Boolean(' + sentPhoto + ')', 8000, 'photo in latest user message')
      await cdp.evaluate(`(() => {
        const card = ${sentPhoto}
        const bounds = card.getBoundingClientRect()
        const view = card.closest('.chat-scroll').getBoundingClientRect()
        if (bounds.top < Math.max(0, view.top) || bounds.bottom > Math.min(innerHeight, view.bottom)) {
          card.scrollIntoView({block:'center', behavior:'instant'})
        }
      })()`)
      await cdp.waitFor(sentPhoto + "?.querySelector('img')?.naturalWidth === 3", 8000, 'sent photo visible')
    } catch (error) {
      const details = await cdp.evaluate(`(async () => {
        const card = ${sentPhoto}, image = card?.querySelector('img')
        const viewport = document.querySelector('.chat-scroll')?.getBoundingClientRect()
        const rect = card?.getBoundingClientRect()
        const details = {
          userRows: document.querySelectorAll('[data-role=user]').length,
          attachment: card?.textContent.slice(0, 100) ?? null,
          rowBounds: rect && [Math.round(rect.top), Math.round(rect.bottom)],
          viewport: viewport && [Math.round(viewport.top), Math.round(viewport.bottom), innerHeight],
          imageWidth: image?.naturalWidth ?? null
        }
        const checkRead = async () => {
          const client = window.__dshClient, id = ${JSON.stringify(sessionId)}
          const row = (await client.history(id)).findLast(message => message.role === 'user')
          const file = row?.attachments?.[0]
          if (!file) return 'no attachment in latest history message'
          const uri = file.uri ?? (file.reference && await client.sessionImage(id, file.reference))
          return uri === 'data:image/png;base64,${photoBase64}' ? 'matched original' : 'unexpected image'
        }
        details.historyRead = await Promise.race([
          checkRead().catch(error => String(error.message).slice(0, 160)),
          new Promise(resolve => setTimeout(() => resolve('timed out'), 4000))
        ])
        return details
      })()`)
      throw new Error(error.message + ' ' + JSON.stringify(details))
    }
    await cdp.evaluate(`(async () => { const client = window.__dshClient; await client.closeSession(); await client.openSession(${JSON.stringify(sessionId)}) })()`)
    await cdp.waitFor(`(async () => {
      const client = window.__dshClient, id = ${JSON.stringify(sessionId)}
      const rows = await client.history(id)
      for (const image of rows.filter(row => row.role === 'user').flatMap(row => row.attachments ?? [])) {
        const uri = image.uri ?? (image.reference && await client.sessionImage(id, image.reference))
        if (uri === 'data:image/png;base64,${photoBase64}') return true
      }
      return false
    })()`, 10000, 'photo in saved history')
    console.log('PASS  Phone photo picker, image-only send, model payload and saved photo — ' + (sessionId.startsWith('codex:') ? 'Codex' : 'DSH'))
  } finally {
    await cdp.send('Emulation.clearDeviceMetricsOverride')
  }
}
