import assert from 'node:assert/strict'

/** Exercise navigation against the already open conversation in a browser test. */
export async function verifyChatScrollNavigation(page) {
  const scroller = await page.waitForSelector('[data-testid="chat-scroll"]', {visible: true})
  const range = await scroller.evaluate(el => el.scrollHeight - el.clientHeight)
  if (range < 180) return
  const box = await scroller.boundingBox()
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.wheel({deltaY: -range - 200})
  const isHidden = () => document.querySelector('[data-testid="header-autohide"]').dataset.hidden === 'true'
  await page.waitForFunction(() => document.querySelector('[data-testid="chat-scroll"]').scrollTop < 2)
  // The earlier wheel gesture has ended. Simulate history or a late image
  // shifting the scroll position while no one is touching the conversation.
  await new Promise(resolve => setTimeout(resolve, 650))
  await scroller.evaluate(el => { el.scrollTop = (el.scrollHeight - el.clientHeight) / 3 })
  await page.waitForFunction(() => document.querySelector('[data-testid="chat-scroll"]').scrollTop > 24)
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  assert.equal(await page.evaluate(isHidden), false, 'history layout must keep navigation visible')
  await page.mouse.wheel({deltaY: 130})
  await page.waitForFunction(isHidden, {timeout: 3000})
  await new Promise(resolve => setTimeout(resolve, 600))
  await page.mouse.wheel({deltaY: -130})
  await page.waitForFunction(() => document.querySelector('[data-testid="header-autohide"]').dataset.hidden === 'false', {timeout: 3000})
}
