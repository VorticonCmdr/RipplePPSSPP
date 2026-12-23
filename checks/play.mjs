// Play a scripted game in Chrome at normal speed and measure how smoothly it runs.
//   node checks/play.mjs --press list|@file [--seconds 100] [--scale 2] [--json file] program
// The presses are those of headless --press. checks/pictures.mjs tells whether the result is right.
import { execFileSync } from 'node:child_process'
import { writeFile } from 'node:fs/promises'
import { loadavg } from 'node:os'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { chromium } from 'playwright-core'
import { clock, eventsFromPresses, readPresses } from '../lab/input.mjs'
import { serve } from '../web/serve.js'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    press: { type: 'string', default: '' },
    seconds: { type: 'string', default: '100' },
    scale: { type: 'string', default: '2' }, // Picture resolution, 1 to 4
    build: { type: 'string' }, // Another folder than build/web
    rewind: { type: 'string', default: 'on' }, // or off
    json: { type: 'string' },
  },
})
if (positionals.length !== 1) throw Error('Give one program to play.')
const presses = await readPresses(values.press)
const seconds = Number(values.seconds)

const site = await serve({ builds: values.build ? { b: resolve(values.build) } : {} })
const browser = await chromium.launch({
  channel: 'chrome',
  args: ['--autoplay-policy=no-user-gesture-required', ...(process.platform === 'darwin' ? ['--use-angle=metal'] : [])],
})
const samples = []
let startMs, errors, renderer = 0
try {
  const page = await browser.newPage()
  // The clock picks the game's random numbers, so every run is the same game.
  await page.addInitScript((options) => (window.rippleOptions = options), {
    rewind: values.rewind === 'on', scale: Number(values.scale), lab: { clock, ...(presses && { events: eventsFromPresses(presses) }) },
  })
  await page.goto(site.url + (values.build ? 'b/' : ''))
  const session = await browser.newBrowserCDPSession()
  const begin = Date.now()
  await page.setInputFiles('#file', positionals[0])
  await page.waitForFunction(() => ripple.stats()?.frames > 0 || ripple.errors.length, null, { polling: 20, timeout: 30000 })
  startMs = Date.now() - begin
  while (samples.length < seconds) {
    samples.push(await page.evaluate(async () => {
      const from = ripple.stats()
      const begin = performance.now()
      Atomics.store(ripple.raw, 9, 0) // Longest frame
      await new Promise((resolve) => setTimeout(resolve, 1000))
      const to = ripple.stats()
      const ms = performance.now() - begin
      return {
        speed: (to.emulatedMs - from.emulatedMs) / ms, fps: ((to.frames - from.frames) * 1000) / ms,
        slowestMs: to.slowestUs / 1000, renderMs: (to.renderUs - from.renderUs) / 1000 / ms,
        gaps: to.soundUnderruns - from.soundUnderruns, dropped: to.soundDropped - from.soundDropped, repeated: to.soundRepeatedMs,
        discMB: to.discKB / 1024, emulatedMs: to.emulatedMs,
      }
    }))
    if (samples.length % 5 === 0) {
      const { processInfo } = await session.send('SystemInfo.getProcessInfo')
      const ids = processInfo.filter(({ type }) => type === 'renderer').map(({ id }) => id)
      const sizes = execFileSync('ps', ['-o', 'rss=', '-p', ids.join()], { encoding: 'utf8' }).trim().split(/\s+/).map(Number)
      renderer = Math.max(renderer, Math.max(...sizes) / 1024)
    }
  }
  errors = await page.evaluate(() => ripple.errors)
} finally {
  await browser.close()
  site.server.close()
}

const sorted = (key) => samples.map((sample) => sample[key]).sort((a, b) => a - b)
const total = (key) => samples.reduce((sum, sample) => sum + sample[key], 0)
const speeds = sorted('speed')
const slow = samples.filter(({ speed }) => speed < 0.97)
console.log(`Load          ${loadavg()[0].toFixed(1)} (1 min average)`)
console.log(`First picture ${startMs} ms after opening the file`)
console.log(`Speed         average ${((total('speed') / samples.length) * 100).toFixed(1)}%, slowest second ${(speeds[0] * 100).toFixed(0)}%, ${slow.length} of ${samples.length} seconds below 97%`)
console.log(`Longest frame ${sorted('slowestMs').at(-1).toFixed(0)} ms; in the median second ${sorted('slowestMs')[samples.length >> 1].toFixed(0)} ms`)
console.log(`Sound         ${total('gaps')} gaps, ${total('dropped')} samples dropped, ${samples.at(-1).repeated} ms repeated to hide lateness`)
console.log(`Memory        ${renderer.toFixed(0)} MB at most in Chrome's page process`)
console.log(`Disc          ${samples.at(-1).discMB.toFixed(0)} MB read`)
for (const sample of samples)
  if (sample.gaps || sample.slowestMs > 50 || sample.speed < 0.97)
    console.log(`  at ${(sample.emulatedMs / 1000).toFixed(0).padStart(3)} s  ${(sample.speed * 100).toFixed(0)}%  longest frame ${sample.slowestMs.toFixed(0)} ms  ${sample.gaps} gaps`)
if (values.json) await writeFile(values.json, JSON.stringify({ load: loadavg(), startMs, renderer, samples }, null, 1))
if (errors.length) console.log('FAIL: ' + errors.join('; '))
process.exit(errors.length ? 1 : 0)
