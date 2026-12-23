// Play Lemmings (Europe, UCES-00109) with a mouse in the installed Chrome, in real time.
//   node checks/pointing.mjs [--shots dir] path/to/Lemmings.ISO
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { launch } from '../lab/run.mjs'
import { serve } from '../web/serve.js'

const { values, positionals } = parseArgs({ allowPositionals: true, options: { shots: { type: 'string' } } })
if (!positionals[0]) throw Error('Give the path of the game')
const game = resolve(positionals[0])
if (values.shots) await mkdir(values.shots, { recursive: true })

const { server, url } = await serve()
const browser = await launch()
const context = await browser.newContext({ viewport: { width: 1280, height: 900 } })
const page = await context.newPage()
const errors = []
page.on('pageerror', (error) => errors.push(error.stack))
const deadline = setTimeout(() => {
  console.error('FAIL: the check took longer than 150 s')
  process.exit(1)
}, 150000)

const emulated = () => page.evaluate(() => ripple.stats().emulatedMs)
const until = (ms) => page.waitForFunction((ms) => ripple.stats()?.emulatedMs >= ms, ms, { timeout: 60000, polling: 10 })
const pointing = () => page.evaluate(() => ripple.stats().pointing)
const wait = async (ms) => until((await emulated()) + ms)
const press = async (key, ms = 200) => {
  await page.keyboard.down(key)
  await wait(ms)
  await page.keyboard.up(key)
}
async function open(options = '') {
  await page.goto(url + options)
  await page.setInputFiles('#file', game)
  await page.waitForFunction(() => ripple.phase === 'started', null, { timeout: 30000 })
}
// A place on the PSP's screen.
async function at(x, y) {
  const box = await page.locator('#screen').boundingBox()
  return [box.x + ((x + 0.5) * box.width) / 480, box.y + ((y + 0.5) * box.height) / 272]
}
const move = async (x, y, steps = 5) => page.mouse.move(...(await at(x, y)), { steps })
const click = async (x, y) => {
  await move(x, y)
  await page.mouse.down()
  await page.waitForTimeout(40)
  await page.mouse.up()
}
// The picture's pixels as numbers, from a screenshot, because the canvas belongs to a worker.
async function picture(name) {
  const png = await page.locator('#screen').screenshot(values.shots && { path: join(values.shots, `${name}.png`) })
  return page.evaluate(async (data) => {
    const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob())
    const context = new OffscreenCanvas(480, 272).getContext('2d')
    context.drawImage(image, 0, 0, 480, 272)
    return [...context.getImageData(0, 0, 480, 272).data]
  }, png.toString('base64'))
}
// How much of the arms of a white cross is there: the game's cursor.
function cross(pixels, x, y) {
  const white = (px, py) => Math.min(...pixels.slice((py * 480 + px) * 4, (py * 480 + px) * 4 + 3)) > 150
  let count = 0
  for (const d of [-6, -5, -4, 4, 5, 6])
    count += [-1, 0, 1].some((o) => white(x + d, y + o)) + [-1, 0, 1].some((o) => white(x + o, y + d))
  return count / 12
}
async function expectCursor(x, y, name) {
  await wait(250)
  const share = cross(await picture(name), x, y)
  assert(share > 0.7, `${name}: the cursor is not at (${x}, ${y}), only ${Math.round(share * 100)}% of it`)
}
async function saves(label) {
  await page.click('#saves')
  await page.click(`[aria-label="${label} slot 1"]`)
}

try {
  // To the first level as fast as possible, and on from there at normal speed.
  await open('?unthrottled')
  for (const ms of [48600, 52600]) {
    await until(ms)
    await press('KeyX')
  }
  await until(55000)
  assert(!(await pointing()), 'the mouse must have no effect in the menus')
  await move(240, 100)
  assert.equal(await page.evaluate(() => document.querySelector('#screen').style.cursor), '')
  await until(56600)
  await press('KeyX')
  await until(60600)
  await press('KeyX')
  await page.waitForFunction(() => ripple.stats().pointing, null, { timeout: 30000, polling: 10 })
  await saves('Save')
  await page.waitForFunction(() => document.querySelector('#savesMessage').textContent === 'Saved.')
  await page.waitForTimeout(1500)
  await open()
  await until(1500)
  await saves('Load')
  await page.waitForFunction(() => ripple.stats().pointing, null, { timeout: 30000 })
  console.log('ok    off in the menus, on in a level')

  for (const [x, y] of [[240, 160], [40, 150], [440, 160], [120, 170]]) {
    await move(x, y)
    await expectCursor(x, y, `at-${x}-${y}`)
  }
  console.log('ok    the cursor is where the mouse is')

  await press('ArrowRight', 500)
  const free = cross(await picture('keyboard'), 120, 170)
  assert(free < 0.5, 'the keys must move the cursor away from a resting mouse')
  await move(230, 160)
  await expectCursor(230, 160, 'mouse-again')
  console.log('ok    the D-pad takes over, and the mouse takes it back')

  // The selected skill has a golden ring around it. Its left and right parts lie beside the icons.
  const selected = async (name) => {
    const pixels = await picture(name)
    // Darker for a skill the level does not offer, but still yellow.
    const yellow = (x, y) => {
      const [r, g, b] = pixels.slice((y * 480 + x) * 4)
      return Math.max(0, Math.min(r, g) - b)
    }
    const counts = Array.from({ length: 8 }, (_, skill) => {
      const middle = 152 + Math.round(skill * 34.8)
      let sum = 0
      for (let y = 247; y < 258; y++) for (const x of [-20, -19, -18, 18, 19, 20]) sum += yellow(middle + x, y)
      return sum
    })
    return counts.indexOf(Math.max(...counts))
  }
  await click(291, 255)
  await wait(900)
  assert.equal(await selected('builder'), 4, 'a click selects the fifth skill')
  await move(240, 100)
  await page.mouse.wheel(0, 100)
  await wait(500)
  assert.equal(await selected('basher'), 5, 'the wheel selects the next skill')
  await click(152, 255)
  await wait(900)
  assert.equal(await selected('climber'), 0, 'a click selects the first skill')
  console.log('ok    skills: click and wheel')

  // The menu must not take the click before it as its answer, which would restart the level.
  await click(20, 100)
  await press('ShiftRight')
  await wait(700)
  assert(!(await pointing()), "the mouse must have no effect in the game's own menu")
  await click(240, 100)
  await wait(500)
  assert(!(await pointing()), 'a click must not choose anything there')
  assert(await page.evaluate(() => ripple.stats().state === 'running'))
  await picture('menu')
  await press('KeyC')
  await page.waitForFunction(() => ripple.stats().pointing, null, { timeout: 5000 })
  console.log("ok    off in the game's own menu")

  await page.keyboard.press('KeyF')
  await page.waitForFunction(() => document.fullscreenElement)
  await page.waitForTimeout(400)
  await move(120, 160)
  await expectCursor(120, 160, 'fullscreen')
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.bar')).opacity), '0', "the bar must not cover the game's buttons")
  console.log('ok    full screen')
  assert.deepEqual(errors, [])
  console.log('PASS')
} catch (error) {
  process.exitCode = 1
  await picture('failure').catch(() => {})
  console.log(`FAIL  ${error.message}`)
} finally {
  clearTimeout(deadline)
  await browser.close()
  server.close()
}
