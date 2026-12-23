// Check the picture resolution setting: before a program starts, while it runs, while it is paused, and after a reload.
//   node checks/resolution.mjs [--shots dir]
import { mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { launch } from '../lab/run.mjs'
import { serve } from '../web/serve.js'

const root = resolve(import.meta.dirname, '..')
const { values } = parseArgs({ options: { shots: { type: 'string' } } })
if (values.shots) await mkdir(values.shots, { recursive: true })
// Its picture hardly changes, so different resolutions can be compared.
const program = resolve(root, 'vendor/ppsspp/pspautotests/demos/celshading.pbp')
const { server, url } = await serve({})
const browser = await launch()
let failed = 0
const check = (ok, text) => {
  if (!ok) failed++
  console.log(`${ok ? 'ok   ' : 'FAIL '} ${text}`)
}

async function open(page, address = url) {
  await page.goto(address)
  await page.setInputFiles('#file', program)
  await page.waitForFunction(() => ripple.stats()?.emulatedMs > 1500, null, { timeout: 30000, polling: 20 })
}

// The size of the canvas, and its picture reduced to the PSP's resolution.
const look = (page) =>
  page.evaluate(() => {
    const screen = document.querySelector('#screen')
    const context = new OffscreenCanvas(480, 272).getContext('2d')
    context.imageSmoothingQuality = 'high'
    context.drawImage(screen, 0, 0, 480, 272)
    return { size: `${screen.width}x${screen.height}`, scale: ripple.stats().scale, pixels: [...context.getImageData(0, 0, 480, 272).data], errors: ripple.errors }
  })
const difference = (a, b) => a.pixels.reduce((sum, value, i) => sum + Math.abs(value - b.pixels[i]), 0) / a.pixels.length

try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } })
  let page = await context.newPage()
  await open(page)
  const first = await look(page)
  check(first.size === '960x544' && first.scale === 2, `starts at 2x: ${first.size}`)

  for (const scale of [1, 3, 4, 2, 4]) {
    await page.selectOption('#scale', String(scale))
    await page.waitForTimeout(400)
    const now = await look(page)
    const off = difference(first, now)
    check(now.size === `${480 * scale}x${272 * scale}` && now.scale === scale && !now.errors.length, `${scale}x while it runs: ${now.size}`)
    check(off < 3, `the same picture: ${off.toFixed(2)} of 255 apart on average`)
    if (values.shots) await page.screenshot({ path: join(values.shots, `${scale}x.png`) })
  }
  check(await page.evaluate(() => document.activeElement.id === 'screen'), 'the keyboard belongs to the game again')

  await page.click('#pause')
  await page.waitForTimeout(200)
  await page.selectOption('#scale', '3')
  await page.waitForTimeout(300)
  const paused = await look(page)
  check(paused.size === '1920x1088' && difference(first, paused) < 3, 'paused: the picture stays')
  check(/once the game continues/.test(await page.textContent('#status')), 'and the page says when it changes')
  await page.click('#pause')
  await page.waitForTimeout(400)
  const resumed = await look(page)
  check(resumed.size === '1440x816' && difference(first, resumed) < 3, `then it changes: ${resumed.size}`)

  await page.click('#saves')
  await page.click('[aria-label="Save slot 1"]')
  await page.waitForFunction(() => document.querySelector('#savesMessage').textContent === 'Saved.', null, { timeout: 10000 })
  await page.click('[aria-label="Load slot 1"]')
  await page.waitForFunction(() => !document.querySelector('#savesDialog').open, null, { timeout: 10000 })
  await page.waitForTimeout(400)
  const restored = await look(page)
  check(restored.size === '1440x816' && difference(first, restored) < 3, 'a save state loads at another resolution than 1x')
  await page.close()

  page = await context.newPage()
  await open(page)
  check((await look(page)).size === '1440x816', 'the next visit remembers 3x')
  await page.close()

  page = await context.newPage()
  await open(page, `${url}?record`)
  check((await look(page)).size === '480x272' && !(await page.isVisible('#scale')), 'recording a replay keeps the original resolution')
  await context.close()
} catch (error) {
  check(false, error.message)
} finally {
  await browser.close()
  server.close()
}
console.log(failed ? 'FAIL' : 'PASS')
process.exit(failed ? 1 : 0)
