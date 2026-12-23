// Check rewinding in the installed Chrome: how far it goes, the picture meanwhile, and playing on afterwards.
//   node checks/rewind.mjs [program]
import { resolve } from 'node:path'
import { launch } from '../lab/run.mjs'
import { serve } from '../web/serve.js'

const program = resolve(process.argv[2] ?? resolve(import.meta.dirname, '../vendor/ppsspp/pspautotests/demos/celshading.pbp'))
const { server, url } = await serve({})
const browser = await launch()
let failed = 0
const check = (ok, text) => {
  if (!ok) failed++
  console.log(`${ok ? 'ok   ' : 'FAIL '} ${text}`)
}
const look = (page) =>
  page.evaluate(() => {
    const context = new OffscreenCanvas(480, 272).getContext('2d')
    context.drawImage(document.querySelector('#screen'), 0, 0, 480, 272)
    const pixels = context.getImageData(0, 0, 480, 272).data
    let lit = 0
    for (let i = 0; i < pixels.length; i += 4) if (pixels[i] + pixels[i + 1] + pixels[i + 2] > 30) lit++
    const sign = document.querySelector('#rewind')
    return { ...ripple.stats(), lit: lit / (480 * 272), sign: sign.hidden ? null : sign.textContent, errors: ripple.errors }
  })
const open = async (page, address, seconds) => {
  await page.goto(address)
  await page.setInputFiles('#file', program)
  await page.waitForFunction((ms) => ripple.stats()?.emulatedMs > ms, seconds * 1000, { timeout: 60000, polling: 20 })
}

try {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage()
  await open(page, url, 2)
  // The first snapshots run code that Chrome hasn't optimized yet.
  await page.evaluate(() => (ripple.raw[17] = 0))
  await page.waitForFunction(() => ripple.stats().emulatedMs > 8000, null, { timeout: 30000 })
  const before = await look(page)
  check(before.longestSnapshotUs > 0 && before.longestSnapshotUs < 16000, `a snapshot blocks the game for ${(before.longestSnapshotUs / 1000).toFixed(1)} ms at most`)

  await page.keyboard.press('KeyR')
  await page.waitForTimeout(400)
  const tapped = await look(page)
  const back = before.emulatedMs - tapped.emulatedMs
  check(back > 0 && back < 2000 && !tapped.rewinding, `a tap goes back a little: ${(back / 1000 + 0.45).toFixed(1)} s`)

  const seen = []
  const end = Date.now() + 2600
  await page.keyboard.down('KeyR')
  while (Date.now() < end) {
    seen.push(await look(page))
    await page.waitForTimeout(60)
  }
  const held = seen.at(-1)
  check(held.rewinding && held.emulatedMs < 2500, `holding goes back to the start: ${(held.emulatedMs / 1000).toFixed(1)} s`)
  check(/as far as it goes/.test(held.sign), `and says so: ${held.sign}`)
  check(seen.every(({ lit }) => lit > before.lit / 2), `the picture never goes black in ${seen.length} looks`)
  await page.waitForTimeout(500)
  check((await look(page)).emulatedMs === held.emulatedMs, 'then it waits there')

  await page.keyboard.up('KeyR')
  await page.waitForTimeout(300)
  const a = await look(page)
  await page.waitForTimeout(2000)
  const b = await look(page)
  const speed = (b.emulatedMs - a.emulatedMs) / 20
  check(!b.rewinding && b.sign === null && speed > 90 && speed < 112, `letting go plays on at ${speed.toFixed(0)}% speed`)
  check(b.soundUnderruns - a.soundUnderruns === 0, 'without sound gaps')

  await page.keyboard.down('KeyR')
  await page.waitForTimeout(300)
  await page.evaluate(() => dispatchEvent(new Event('blur')))
  await page.waitForTimeout(400)
  check(!(await look(page)).rewinding, 'losing focus ends it')
  await page.keyboard.up('KeyR')

  // Loading a state is a jump that can be undone.
  await page.click('#saves')
  await page.click('[aria-label="Save slot 1"]')
  await page.waitForFunction(() => document.querySelector('#savesMessage').textContent === 'Saved.', null, { timeout: 10000 })
  await page.click('[aria-label="Load slot 1"]')
  await page.waitForFunction(() => !document.querySelector('#savesDialog').open, null, { timeout: 10000 })
  await page.selectOption('#scale', '1')
  await page.waitForTimeout(1500)
  const rewind = await page.locator('#pad [data-action=rewind]').boundingBox()
  await page.mouse.move(rewind.x + 5, rewind.y + rewind.height / 2)
  await page.mouse.down()
  await page.waitForTimeout(700)
  const mouse = await look(page)
  await page.mouse.up()
  await page.waitForTimeout(300)
  const last = await look(page)
  check(mouse.rewinding && !last.rewinding && !last.errors.length, `the mouse works too, after a loaded state and another resolution ${last.errors}`)
  await page.close()

  const recording = await browser.newPage()
  await open(recording, `${url}?record`, 2)
  await recording.keyboard.down('KeyR')
  await recording.waitForTimeout(400)
  const now = await look(recording)
  check(!now.rewinding && /cannot go back/.test(await recording.textContent('#status')), 'a recording cannot go back, and the page says so')
} catch (error) {
  check(false, error.message)
} finally {
  await browser.close()
  server.close()
}
console.log(failed ? 'FAIL' : 'PASS')
process.exit(failed ? 1 : 0)
