// Check keyboard, gamepad, touch, full screen and automatic pausing in the installed Chrome.
//   node checks/controls.mjs [--shots dir]
// Uses the fake core, so it needs no built emulator. Gamepads are simulated, touches go through Chrome.
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { chromium } from 'playwright-core'
import { serve } from '../web/serve.js'

const { shots } = parseArgs({ options: { shots: { type: 'string' } } }).values
if (shots) await mkdir(shots, { recursive: true })

const [select, start, up, right, down, left, l, r] = [0x1, 0x8, 0x10, 0x20, 0x40, 0x80, 0x100, 0x200]
const [triangle, circle, cross, square] = [0x1000, 0x2000, 0x4000, 0x8000]
const full = 32767

const site = await serve({ fixtures: true })
const browser = await chromium.launch({
  channel: 'chrome',
  args: ['--autoplay-policy=no-user-gesture-required', ...(process.platform === 'darwin' ? ['--use-angle=metal'] : [])],
  timeout: 20000,
})
const deadline = setTimeout(() => {
  console.error('FAIL: the check took longer than 60 s')
  process.exit(1)
}, 60000)

const errors = []

// Runs in the page before its own scripts.
function fakes() {
  window.pads = []
  navigator.getGamepads = () => window.pads
  window.plug = (mapping = 'standard') => {
    const button = () => ({ pressed: false, touched: false, value: 0 })
    const pad = { index: 0, connected: true, mapping, axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, button) }
    window.pads = [pad]
    dispatchEvent(new Event('gamepadconnected'))
  }
  window.unplug = () => {
    window.pads = [null]
    dispatchEvent(new Event('gamepaddisconnected'))
  }
  window.frames = 0
  const frame = window.requestAnimationFrame
  window.requestAnimationFrame = (callback) => {
    window.frames++
    return frame.call(window, callback)
  }
  // Chrome's automation keeps every tab visible, so the check changes what the page is told.
  window.hide = (hidden) => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
    document.dispatchEvent(new Event('visibilitychange'))
  }
}

async function open({ width = 1280, height = 860, init, begin = true } = {}) {
  const context = await browser.newContext({ viewport: { width, height } })
  const page = await context.newPage()
  page.on('pageerror', (error) => errors.push(error.stack))
  page.on('console', (message) => message.type() === 'error' && errors.push(message.text()))
  await page.addInitScript(fakes)
  if (init) await page.addInitScript(init)
  await page.goto(`${site.url}?core=/fixtures/fake-core.js`)
  if (begin) await run(page)
  const cdp = await context.newCDPSession(page)
  const touch = (type, ...points) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y, id = 0]) => ({ x, y, id })) })
  return { page, touch, context }
}

async function run(page) {
  await page.setInputFiles('#file', { name: 'demo.pbp', mimeType: '', buffer: Buffer.from('\x7fELF') })
  await page.waitForFunction(() => ripple.phase === 'started')
}

const state = (page) => page.evaluate(() => [...ripple.input].map((_, i) => Atomics.load(ripple.input, i)))

// Wait for the values, because gamepads and touches arrive with the next frame.
async function expectInput(page, mask, x = 0, y = 0, what = '', slack = 0) {
  const good = ([m, a, b]) => m === mask && Math.abs(a - x) <= slack && Math.abs(b - y) <= slack
  let now
  for (let i = 0; i < 40; i++) {
    now = await state(page)
    if (good(now)) return
    await page.waitForTimeout(25)
  }
  assert.deepEqual(now.slice(0, 3), [mask, x, y], what)
}
const settle = (page) => page.waitForTimeout(80)
const centre = async (page, selector) => {
  const box = await page.locator(selector).boundingBox()
  assert(box, `${selector} is not visible`)
  return { ...box, cx: box.x + box.width / 2, cy: box.y + box.height / 2 }
}
const at = async (page, selector, id) => {
  const { cx, cy } = await centre(page, selector)
  return [cx, cy, id]
}
const touching = (page) => page.locator('#touch').evaluate((element) => !element.hidden)
const shot = (page, name) => shots && page.screenshot({ path: join(shots, `${name}.png`) })
const overlap = (a, b) =>
  a.x < b.x + b.width - 1 && b.x < a.x + a.width - 1 && a.y < b.y + b.height - 1 && b.y < a.y + a.height - 1

async function keyboard() {
  const { page, context } = await open()
  await shot(page, 'desktop')
  const map = {
    ArrowUp: up, ArrowRight: right, ArrowDown: down, ArrowLeft: left, KeyX: cross, KeyC: circle, KeyS: square,
    KeyD: triangle, KeyQ: l, KeyW: r, Enter: start, ShiftRight: select, Backspace: select,
  }
  for (const [key, mask] of Object.entries(map)) {
    await page.keyboard.down(key)
    await expectInput(page, mask, 0, 0, key)
    await page.keyboard.up(key)
    await expectInput(page, 0, 0, 0, `${key} released`)
  }
  for (const [key, x, y] of [['KeyI', 0, full], ['KeyK', 0, -full], ['KeyJ', -full, 0], ['KeyL', full, 0]]) {
    await page.keyboard.down(key)
    await expectInput(page, 0, x, y, key)
    await page.keyboard.up(key)
    await expectInput(page, 0, 0, 0, `${key} released`)
  }
  await page.keyboard.down('KeyX')
  await page.keyboard.down('KeyL')
  await expectInput(page, cross, full, 0)
  await page.evaluate(() => dispatchEvent(new Event('blur')))
  await expectInput(page, 0, 0, 0, 'blur')
  assert.equal((await state(page))[3], 0, 'losing focus must not pause')
  await page.keyboard.up('KeyL')
  await page.keyboard.up('KeyX')
  await page.keyboard.down('KeyX')
  await page.keyboard.down('Meta')
  await expectInput(page, 0, 0, 0, 'Command')
  await page.keyboard.up('Meta')
  await page.keyboard.up('KeyX')
  await context.close()
}

async function gamepad() {
  const { page, context } = await open()
  const press = (index, pressed) => page.evaluate(([i, on]) => (pads[0].buttons[i].pressed = on), [index, pressed])
  const push = (x, y) => page.evaluate((axes) => (pads[0].axes = [...axes, 0, 0]), [x, y])

  const idle = await page.evaluate(() => frames)
  await settle(page)
  assert.equal(await page.evaluate(() => frames), idle, 'no polling without a gamepad')

  await page.evaluate(() => plug())
  const masks = [cross, circle, square, triangle, l, r, l, r, select, start, 0, 0, up, down, left, right, 0]
  for (const [index, mask] of masks.entries()) {
    await press(index, true)
    if (!mask) await settle(page)
    await expectInput(page, mask, 0, 0, `gamepad button ${index}`)
    await press(index, false)
    await expectInput(page, 0, 0, 0, `gamepad button ${index} released`)
  }

  await press(0, true)
  await push(0.1, -0.1)
  await expectInput(page, cross, 0, 0, 'inside the dead zone')
  await push(0.55, 0)
  await expectInput(page, cross, full / 2, 0, 'half way', 1)
  for (const [x, y] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    await push(x, y)
    await expectInput(page, cross, x * full, -y * full, `stick ${x} ${y}`)
  }
  await push(1, 1)
  await expectInput(page, cross, full * Math.SQRT1_2, -full * Math.SQRT1_2, 'corner', 1)

  // Buttons add up, and the stick pushed furthest wins.
  await push(0.3, 0)
  await page.keyboard.down('KeyC')
  await page.keyboard.down('KeyJ')
  await expectInput(page, cross | circle, -full, 0, 'keyboard and gamepad')
  await page.keyboard.up('KeyJ')
  await expectInput(page, cross | circle, (full * 0.15) / 0.8, 0, 'gamepad stick again', 1)
  await page.keyboard.up('KeyC')
  await expectInput(page, cross, (full * 0.15) / 0.8, 0, 'gamepad alone', 1)

  await page.evaluate(() => unplug())
  await expectInput(page, 0, 0, 0, 'unplugged while holding')
  await settle(page)
  const after = await page.evaluate(() => frames)
  await settle(page)
  assert.equal(await page.evaluate(() => frames), after, 'polling stops without a gamepad')

  // Paused games are not polled, and the held button is back afterwards.
  await page.evaluate(() => plug())
  await press(1, true)
  await expectInput(page, circle)
  await page.click('#pause')
  await expectInput(page, 0, 0, 0, 'gamepad while paused')
  await page.click('#pause')
  await expectInput(page, circle, 0, 0, 'gamepad after a pause')
  await page.evaluate(() => unplug())

  // An unknown layout is reported once and otherwise ignored.
  const status = page.locator('#status')
  await page.evaluate(() => plug(''))
  assert.equal(await status.textContent(), 'This gamepad is not supported')
  await press(0, true)
  await settle(page)
  await expectInput(page, 0, 0, 0, 'unknown layout')
  await page.waitForFunction(() => document.querySelector('#status').textContent === 'demo.pbp', null, { timeout: 8000 })
  await page.evaluate(() => (unplug(), plug('')))
  assert.equal(await status.textContent(), 'demo.pbp', 'reported only once')
  await context.close()
}

async function touches() {
  const { page, touch, context } = await open({ width: 1024, height: 768 })
  assert.equal(await touching(page), false, 'hidden until touched')
  const tap = async (selector) => {
    await touch('touchStart', await at(page, selector))
    await touch('touchEnd')
  }
  await tap('#screen')
  assert.equal(await touching(page), true, 'shown by a touch')
  await expectInput(page, 0)
  await shot(page, 'touch-1024x768')

  const picture = await centre(page, '#viewport')
  for (const bank of ['.bank.left', '.bank.right'])
    assert(!overlap(await centre(page, bank), picture), `${bank} covers the picture`)
  assert(Math.abs(picture.width / picture.height - 480 / 272) < 0.01, 'picture shape')

  const buttons = [select, start, l, r, triangle, circle, cross, square]
  for (const mask of buttons) {
    const selector = `#touch [data-button='0x${mask.toString(16)}']`
    await touch('touchStart', await at(page, selector))
    await expectInput(page, mask, 0, 0, selector)
    await touch('touchEnd')
    await expectInput(page, 0, 0, 0, `${selector} released`)
  }

  // One finger slides around the cross, through the diagonals and past the edge.
  const pad = await centre(page, '#touch .dpad')
  const on = (x, y, id) => [pad.cx + (x * pad.width) / 2, pad.cy + (y * pad.height) / 2, id]
  await touch('touchStart', on(0, -0.7))
  await expectInput(page, up, 0, 0, 'd-pad up')
  for (const [x, y, mask] of [
    [0.6, -0.6, up | right], [0.7, 0, right], [0.6, 0.6, right | down], [0, 0.7, down],
    [-0.6, 0.6, down | left], [-0.7, 0, left], [-0.6, -0.6, left | up], [0, 0, 0], [0, 1.3, down],
  ]) {
    await touch('touchMove', on(x, y))
    await expectInput(page, mask, 0, 0, `d-pad at ${x} ${y}`)
  }
  await touch('touchEnd')
  await expectInput(page, 0, 0, 0, 'd-pad released')

  // Two and three fingers at once, lifted one after the other.
  const stick = await centre(page, '#touch .stick')
  const crossAt = await at(page, `#touch [data-button='0x4000']`, 1)
  await touch('touchStart', on(0.7, 0, 0))
  await touch('touchStart', on(0.7, 0, 0), crossAt)
  await expectInput(page, right | cross, 0, 0, 'two touches')
  await touch('touchEnd', on(0.7, 0, 0)) // Chrome lifts the points named here.
  await expectInput(page, cross, 0, 0, 'first finger lifted')
  const far = [stick.cx - stick.width, stick.cy, 2]
  await touch('touchStart', crossAt, [stick.cx, stick.cy, 2])
  await expectInput(page, cross, 0, 0, 'stick in the middle')
  await touch('touchMove', crossAt, far)
  await expectInput(page, cross, -full, 0, 'stick fully left', 200)
  await touch('touchMove', crossAt, [stick.cx, stick.cy - stick.height, 2])
  await expectInput(page, cross, 0, full, 'stick fully up', 200)
  await touch('touchCancel')
  await expectInput(page, 0, 0, 0, 'touch cancelled')

  await touch('touchStart', on(0.7, 0))
  await expectInput(page, right)
  await page.evaluate(() => dispatchEvent(new Event('blur')))
  await expectInput(page, 0, 0, 0, 'blur while touching')
  await touch('touchEnd')

  // The keyboard hides the controls and drops what they held.
  await touch('touchStart', on(0.7, 0))
  await expectInput(page, right)
  await page.keyboard.down('KeyX')
  await expectInput(page, cross, 0, 0, 'keyboard instead of touch')
  assert.equal(await touching(page), false, 'hidden by the keyboard')
  await touch('touchEnd')
  await page.keyboard.up('KeyX')

  // So does a gamepad once it is used, but not by being connected.
  await tap('#screen')
  await page.evaluate(() => plug())
  await settle(page)
  assert.equal(await touching(page), true, 'an idle gamepad changes nothing')
  await page.evaluate(() => (pads[0].buttons[0].pressed = true))
  await expectInput(page, cross)
  assert.equal(await touching(page), false, 'hidden by the gamepad')
  await page.evaluate(() => unplug())

  // A tap on a button works although showing the controls moves it.
  await tap('#pause')
  await page.waitForFunction(() => Atomics.load(ripple.input, 3) === 1)
  assert.equal(await touching(page), true, 'shown by a tap on a button')
  await context.close()
}

async function smallTouch() {
  const { page, touch, context } = await open({
    width: 844,
    height: 390,
    init: () => {
      const real = window.matchMedia
      window.matchMedia = (query) => (query === '(any-hover: none)' ? { matches: true } : real.call(window, query))
    },
  })
  assert.equal(await touching(page), true, 'shown at once on a touch-only device')
  await shot(page, 'touch-844x390')
  const screen = { x: 0, y: 0, width: 844, height: 390 }
  const inside = async (selector) => {
    const box = await centre(page, selector)
    assert(
      box.x >= -1 && box.y >= -1 && box.x + box.width <= screen.width + 1 && box.y + box.height <= screen.height + 1,
      `${selector} is cut off: ${JSON.stringify(box)}`,
    )
    return box
  }
  const picture = await inside('#viewport')
  for (const bank of ['.bank.left', '.bank.right'])
    assert(!overlap(await inside(bank), picture), `${bank} covers the picture`)

  await touch('touchStart', await at(page, '#fullscreen'))
  await touch('touchEnd')
  await page.waitForFunction(() => document.fullscreenElement?.id === 'player')
  await settle(page)
  for (const selector of ['.bank.left', '.bank.right', '.bar']) {
    screen.width = await page.evaluate(() => innerWidth)
    screen.height = await page.evaluate(() => innerHeight)
    await inside(selector)
  }
  await touch('touchStart', await at(page, `#touch [data-button='0x2000']`))
  await expectInput(page, circle, 0, 0, 'touch in full screen')
  await shot(page, 'fullscreen-touch')
  await touch('touchEnd')
  await context.close()

  const upright = await open({ width: 600, height: 960 })
  await upright.touch('touchStart', await at(upright.page, '#screen'))
  await upright.touch('touchEnd')
  await shot(upright.page, 'touch-upright')
  assert(!overlap(await centre(upright.page, '.bank.left'), await centre(upright.page, '#viewport')))
  await upright.context.close()
}

async function fullscreen() {
  const { page, context } = await open()
  const active = () => page.evaluate(() => document.fullscreenElement?.id ?? null)
  await page.evaluate(() => {
    window.masks = []
    const store = Atomics.store
    Atomics.store = (array, index, value) => (array === ripple.input && index === 0 && masks.push(value), store(array, index, value))
  })
  await page.keyboard.press('KeyF')
  await page.waitForFunction(() => document.fullscreenElement)
  assert.equal(await active(), 'player')
  await settle(page)
  const screen = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }))
  const picture = await centre(page, '#screen')
  const width = Math.min(screen.width, (screen.height * 480) / 272)
  assert(Math.abs(picture.width - width) < 1.5, `picture is ${picture.width} wide instead of ${width}`)
  assert(Math.abs(picture.width / picture.height - 480 / 272) < 0.01, 'picture shape in full screen')
  assert(Math.abs(picture.cx - screen.width / 2) < 1.5 && Math.abs(picture.cy - screen.height / 2) < 1.5, 'centred')

  const cursor = () => page.locator('#screen').evaluate((element) => getComputedStyle(element).cursor)
  await page.mouse.move(300, 300)
  await page.mouse.move(310, 300)
  await settle(page)
  assert.equal(await cursor(), 'auto')
  await shot(page, 'fullscreen-bar')
  await page.waitForTimeout(1500)
  assert.equal(await cursor(), 'auto', 'pointer hidden too early')
  await page.waitForTimeout(700)
  assert.equal(await cursor(), 'none', 'pointer hidden after 2 s')
  await shot(page, 'fullscreen')
  await page.mouse.move(320, 300)
  assert.equal(await cursor(), 'auto', 'pointer back after moving')

  await page.keyboard.press('KeyX') // Keys still reach the game.
  await page.keyboard.press('KeyF')
  await page.waitForFunction(() => !document.fullscreenElement)
  const masks = new Set(await page.evaluate(() => masks))
  assert.deepEqual([...masks].sort(), [0, cross], 'F must not reach the game')

  await page.click('#fullscreen')
  await page.waitForFunction(() => document.querySelector('#fullscreen').textContent === 'Exit full screen')
  await page.click('#fullscreen')
  await page.waitForFunction(() => !document.fullscreenElement)
  await page.keyboard.press('Control+KeyF')
  await settle(page)
  assert.equal(await active(), null, 'Ctrl+F belongs to the browser')
  await context.close()
}

async function pausing() {
  const { page, context } = await open()
  const expectPause = async (paused, what) => {
    await page
      .waitForFunction(
        ([flag, sound]) => Atomics.load(ripple.input, 3) === flag && ripple.sound.context.state === sound,
        [Number(paused), paused ? 'suspended' : 'running'],
        { timeout: 3000 },
      )
      .catch(() => assert.fail(what))
    assert.equal(await page.locator('#pause').textContent(), paused ? 'Resume' : 'Pause', what)
  }
  const hide = (hidden) => page.evaluate((value) => window.hide(value), hidden)
  await expectPause(false, 'running at first')
  await page.keyboard.down('KeyX')
  await expectInput(page, cross)
  await hide(true)
  await expectPause(true, 'paused while hidden')
  await expectInput(page, 0, 0, 0, 'hiding releases the keys')
  await page.keyboard.up('KeyX')
  const time = await page.evaluate(() => ripple.stats().emulatedMs)
  await settle(page)
  assert.equal(await page.evaluate(() => ripple.stats().emulatedMs), time, 'emulated time stands still')
  await hide(false)
  await expectPause(false, 'goes on when visible')

  await page.click('#pause')
  await expectPause(true, 'paused by hand')
  await hide(true)
  await expectPause(true, 'still paused while hidden')
  await hide(false)
  await settle(page)
  await expectPause(true, 'stays paused by hand')
  await page.click('#pause')
  await expectPause(false, 'resumed by hand')
  await context.close()

  // A program that finishes loading in a hidden tab waits there.
  const late = await open({ begin: false })
  await late.page.evaluate(() => window.hide(true))
  await run(late.page)
  await late.page.waitForFunction(() => Atomics.load(ripple.input, 3) === 1 && ripple.sound.context.state === 'suspended')
  await late.page.evaluate(() => window.hide(false))
  await late.page.waitForFunction(() => Atomics.load(ripple.input, 3) === 0 && ripple.sound.context.state === 'running')
  await late.context.close()
}

// What web/pointing.js tells the emulator about the mouse. The fake core never offers pointing by itself.
async function mouse() {
  const { page, context } = await open()
  const read = () => page.evaluate(() => [...new Int32Array(ripple.input.buffer, ripple.input.byteOffset + 16, 4)])
  const offer = (on) => page.evaluate((on) => Atomics.store(ripple.raw, 14, on), Number(on))
  const box = await page.locator('#screen').boundingBox()
  const move = (x, y) => page.mouse.move(box.x + box.width * x, box.y + box.height * y)
  await page.evaluate(() => new Int32Array(ripple.input.buffer, ripple.input.byteOffset + 16, 4).set([-16, -16, 0, 0]))

  await move(0.5, 0.5)
  await page.mouse.down()
  await page.mouse.up()
  assert.deepEqual(await read(), [-16, -16, 0, 0], 'no effect unless the game supports it')

  await offer(true)
  await move(0.25, 0.75)
  const [x, y] = await read()
  assert(Math.abs(x - 120 * 16) <= 16 && Math.abs(y - 204 * 16) <= 16, `a quarter from the left (${x}, ${y})`)
  await page.mouse.down()
  assert.equal((await read())[2], 1, 'button down')
  await page.mouse.up()
  assert.equal((await read())[2], 2, 'button up')
  await page.mouse.down({ button: 'right' })
  await page.mouse.up({ button: 'right' })
  assert.equal((await read())[2], 2, 'only the left button counts')
  await page.mouse.wheel(0, 100)
  await page.mouse.wheel(0, -100)
  await page.mouse.wheel(0, -100)
  await page.waitForFunction(() => new Int32Array(ripple.input.buffer, ripple.input.byteOffset + 16, 4)[3] === -1)

  await page.mouse.down()
  await page.evaluate(() => dispatchEvent(new Event('blur')))
  assert.deepEqual((await read()).slice(0, 3), [-16, -16, 4], 'losing focus lets go')
  await page.mouse.up()
  assert.equal((await read())[2], 4, 'and only once')

  await move(0.5, 0.5)
  await page.click('#pause')
  await move(0.4, 0.4)
  await page.mouse.down()
  await page.mouse.up()
  assert.equal((await read())[2], 4, 'no clicks while paused')
  await page.click('#pause')
  await move(0.5, 0.5)
  assert((await read())[0] > 0)
  await page.mouse.move(2, 2)
  assert.deepEqual((await read()).slice(0, 2), [-16, -16], 'outside the picture')
  await context.close()
}

// The controller drawn below the picture: its keys, its lights and clicks on it.
async function drawnPad() {
  const { page, touch, context } = await open()
  const lit = () => page.locator('#pad .active:not(.nub)').evaluateAll((all) => all.map((one) => Object.values(one.dataset)[0]))
  // The key named on each button has to be the one that works.
  const keys = await page.locator('#pad [data-code]').evaluateAll((all) =>
    all.map((cap) => [cap.dataset.code, cap.textContent, Object.values(cap.parentElement.dataset)[0]]))
  assert.equal(keys.length, 12)
  for (const [code, name, control] of [...keys, ['Enter', 'Enter', '0x8'], ['ShiftRight', 'R Shift', '0x1'],
    ['ArrowUp', '', '0x10'], ['ArrowRight', '', '0x20'], ['ArrowDown', '', '0x40'], ['ArrowLeft', '', '0x80']]) {
    if (code === 'KeyF') continue // Would open full screen.
    if (code.startsWith('Key')) assert.equal(name, code.slice(3))
    await page.keyboard.down(code)
    assert.deepEqual(await lit(), [control], `${code} lights its button`)
    await page.keyboard.up(code)
    assert.deepEqual(await lit(), [], `${code} goes out`)
  }
  for (const mask of [cross, circle, square, triangle, l, r, start, select, up, right, down, left]) {
    const { cx, cy } = await centre(page, `#pad [data-button="0x${mask.toString(16)}"]`)
    await page.mouse.move(cx, mask & (l | r) ? cy - 8 : cy) // The body covers the lower half of L and R.
    await page.mouse.down()
    await expectInput(page, mask, 0, 0, `click on 0x${mask.toString(16)}`)
    await page.mouse.up()
    await expectInput(page, 0, 0, 0, 'let go')
  }
  const stick = await centre(page, '#pad .stick')
  await page.mouse.move(stick.cx, stick.cy)
  await page.mouse.down()
  await page.mouse.move(stick.cx + 200, stick.cy)
  await expectInput(page, 0, full, 0, 'the stick follows the mouse', 200)
  await page.mouse.up()
  await expectInput(page, 0, 0, 0, 'the stick returns')

  const { bottom, height } = await page.evaluate(() => ({ bottom: document.querySelector('#pad').getBoundingClientRect().bottom, height: innerHeight }))
  assert(bottom <= height, `the controller fits below the picture: ${bottom} of ${height}`)
  await touch('touchStart', await at(page, '#screen', 1))
  await touch('touchEnd')
  await settle(page)
  assert.equal(await page.locator('#pad').isVisible(), false, 'the on-screen controls take its place')
  await context.close()
}

let failed = 0
for (const check of [keyboard, drawnPad, gamepad, touches, smallTouch, fullscreen, pausing, mouse]) {
  const begun = performance.now()
  try {
    await check()
    assert.deepEqual(errors, [], 'errors in the page')
    console.log(`ok    ${check.name} (${((performance.now() - begun) / 1000).toFixed(1)} s)`)
  } catch (error) {
    failed++
    errors.length = 0
    console.log(`FAIL  ${check.name}: ${error.stack}`)
  }
}
clearTimeout(deadline)
await browser.close()
site.server.closeAllConnections()
site.server.close()
console.log(failed ? `FAIL: ${failed} part(s)` : 'PASS')
process.exitCode = failed ? 1 : 0
