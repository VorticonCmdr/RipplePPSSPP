// Does the lab do its job? In Chrome:
//   record   a session played with the keyboard at normal speed, replayed without a speed limit, gives the
//            same hashes of the CPU, the memory and the sound
//   notice   changed input, and nothing else, gives other hashes
// Also checks the benchmark's statistics.
//   node checks/lab.mjs [program]
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { launch, readScenes, runScene } from '../lab/run.mjs'
import { compare, interval, median } from '../lab/statistics.mjs'
import { serve } from '../web/serve.js'

assert.equal(median([3, 1, 2]), 2)
assert.equal(median([4, 1, 2, 3]), 2.5)
assert.deepEqual(interval([6, 5, 4, 3, 2, 1]), [1, 6]) // 1/32 outside: 96.9%
assert.deepEqual(interval([9, 8, 7, 6, 5, 4, 3, 2, 1]), [2, 8]) // 96.1%
const a = [100, 101, 99, 100, 102, 98]
assert.equal(compare(a, a.map((time) => time * 1.05)).verdict, 'slower')
assert.equal(compare(a, a.map((time) => time * 0.95)).verdict, 'faster')
assert.equal(compare(a, a.map((time) => time * 1.01)).verdict, 'no clear difference')
assert.equal(compare(a, a.map((time, i) => time * (i ? 1.05 : 0.99))).verdict, 'no clear difference')
console.log('ok  statistics')

const file = resolve(process.argv[2] ?? join(import.meta.dirname, '../vendor/ppsspp/pspautotests/demos/controller.pbp'))
const seconds = 10
const hashes = Array.from({ length: seconds }, (_, i) => i + 1).join()
const temporary = await mkdtemp(join(tmpdir(), 'ripple-lab-'))
const { server, url } = await serve()
const browser = await launch()
let failed = true
try {
  const context = await browser.newContext({ acceptDownloads: true })
  const page = await context.newPage()
  await page.addInitScript((hashes) => (window.rippleOptions = { lab: { hashes } }), hashes)
  await page.goto(url + '?record')
  await page.setInputFiles('#file', file)
  await page.waitForFunction(() => ripple.stats()?.emulatedMs > 1000)
  await page.locator('canvas').click()
  // The buttons and the stick.
  for (const key of ['ArrowDown', 'KeyX', 'KeyI', 'ArrowRight', 'KeyJ', 'KeyC', 'KeyQ', 'ArrowUp', 'KeyL']) {
    await page.keyboard.down(key)
    await page.waitForTimeout(170)
    await page.keyboard.up(key)
    await page.waitForTimeout(130)
  }
  await page.waitForFunction((count) => ripple.labLog.length === count || ripple.errors.length, seconds, { timeout: 60000 })
  const recorded = await page.evaluate(() => ripple.labLog.map(({ text }) => text))
  assert.equal(recorded.length, seconds, 'the recorded program stopped early')
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#replay').click()])
  await download.saveAs(join(temporary, 'session.replay.json'))
  await context.close()

  const replay = JSON.parse(await readFile(join(temporary, 'session.replay.json'), 'utf8'))
  const events = replay.events.split(',').map((event) => event.split(':').map(Number))
  const buttons = events.reduce((all, [, buttons]) => all | buttons, 0)
  const stick = events.some(([, , x, y]) => x || y)
  assert.ok(events.length >= 12 && buttons && stick, `only ${events.length} events, buttons ${buttons}, stick ${stick}`)

  await writeFile(join(temporary, 'scenes.json'), JSON.stringify([
    { name: 'session', file, replay: 'session.replay.json' },
    { name: 'changed', file, replay: 'changed.replay.json' },
  ]))
  await writeFile(join(temporary, 'changed.replay.json'), JSON.stringify({ ...replay, events: '0:0:0:0' }))
  const scenes = await readScenes([join(temporary, 'scenes.json')])
  const [session, changed] = await Promise.all(scenes.map(async (scene) =>
    (await runScene(browser, url, scene, { lab: { hashes }, finished: seconds })).map(({ text }) => text)))
  assert.deepEqual(session, recorded)
  console.log(`ok  record: ${events.length} events, ${seconds} equal hashes`)
  assert.notDeepEqual(changed, recorded)
  console.log('ok  notice: other input, other hashes')
  failed = false
} catch (error) {
  console.log('FAIL', error.message.slice(0, 1500))
} finally {
  await browser.close()
  server.close()
  await rm(temporary, { recursive: true, force: true })
}
console.log(failed ? 'FAIL' : 'PASS')
process.exit(failed ? 1 : 0)
