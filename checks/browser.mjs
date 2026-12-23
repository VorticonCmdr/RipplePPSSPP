// Run a program in the installed Chrome and check rendering, speed and independence
// from the page's main thread. See `usage` below. Needs `npm install` once.
import { stat, writeFile } from 'node:fs/promises'
import { loadavg } from 'node:os'
import { parseArgs } from 'node:util'
import { chromium } from 'playwright-core'
import { serve } from '../web/serve.js'

const usage = `node checks/browser.mjs <program file> [options]
  --core url          core worker script (default ./core.js)
  --seconds n         length of the speed and responsiveness window (default 4)
  --cpu name          jit, ir or interpreter
  --unthrottled       run emulation as fast as possible
  --animated          fail when the picture does not change
  --screenshot file   save a PNG of the canvas as Chrome shows it
  --json file         save all measurements
  --start-timeout n   seconds to wait for the program to boot (default 25)
  --inject file       extra script to run in the page first (for the fixtures)
  --headed            show the browser window`

const stallMs = 500
const stallCount = 3
const settleMs = 1000 // Startup work is allowed to disturb the page this long.
const minStallRatio = 0.8

function parse() {
  const text = { type: 'string' }
  const flag = { type: 'boolean' }
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      core: text,
      seconds: { type: 'string', default: '4' },
      cpu: { type: 'string', default: 'jit' },
      unthrottled: flag,
      animated: flag,
      headed: flag,
      screenshot: text,
      json: text,
      inject: text,
      'start-timeout': { type: 'string', default: '25' },
    },
  })
  const seconds = Number(values.seconds)
  const startTimeout = Number(values['start-timeout'])
  if (positionals.length !== 1) throw Error('Expected one program file.')
  if (!(seconds > 0) || !(startTimeout > 0)) throw Error('Times must be positive numbers.')
  if (!['jit', 'ir', 'interpreter'].includes(values.cpu)) throw Error('--cpu must be jit, ir or interpreter.')
  return { ...values, seconds, startTimeout, file: positionals[0] }
}

// Runs in the page before its own scripts.
function instrument() {
  const probe = { longtasks: [], stalls: [] }
  new PerformanceObserver((list) => {
    for (const { startTime, duration } of list.getEntries())
      probe.longtasks.push({ start: startTime, ms: duration })
  }).observe({ type: 'longtask', buffered: true })

  const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms))
  const spread = (values) => {
    const sorted = values.toSorted((a, b) => a - b)
    const at = (part) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * part))]
    return { count: sorted.length, median: at(0.5), p95: at(0.95), max: sorted.at(-1) }
  }
  const sample = () => ({ time: performance.now(), ...ripple.stats() })
  const advance = (from, to) => ({
    wallMs: to.time - from.time,
    emulatedMs: to.emulatedMs - from.emulatedMs,
    frames: to.frames - from.frames,
    vblanks: to.vblanks - from.vblanks,
    loops: to.loops - from.loops,
    // Time in the render thread's callback, including waiting for the next frame.
    soundUnderruns: to.soundUnderruns - from.soundUnderruns,
    soundDropped: to.soundDropped - from.soundDropped,
    renderMs: ((to.renderUs - from.renderUs) >>> 0) / 1000,
  })

  probe.gpu = () => {
    const gl = document.createElement('canvas').getContext('webgl2')
    if (!gl) return null
    const info = gl.getExtension('WEBGL_debug_renderer_info')
    const name = gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER)
    gl.getExtension('WEBGL_lose_context')?.loseContext()
    return name
  }

  probe.run = async (ms) => {
    let running = true
    const gaps = []
    const pings = []
    const begin = sample()
    let previous = null
    requestAnimationFrame(function frame() {
      // Use the real time, because the callback's own timestamp hides a late start.
      const now = performance.now()
      if (previous !== null) gaps.push(now - previous)
      previous = now
      if (running) requestAnimationFrame(frame)
    })
    const { port1, port2 } = new MessageChannel()
    const ping = () => running && port2.postMessage(performance.now())
    port1.onmessage = ({ data }) => {
      pings.push(performance.now() - data)
      setTimeout(ping, 4)
    }
    ping()
    await sleep(ms)
    running = false
    const end = sample()
    port1.close()
    probe.window = { start: begin.time, end: end.time }
    return {
      ...advance(begin, end),
      frameGaps: gaps.length ? spread(gaps) : null,
      pings: pings.length ? spread(pings) : null,
    }
  }

  // Compare an idle stretch with an equally long one that blocks this thread.
  // Both ends are read from shared memory by this thread, without yielding.
  probe.stall = async (ms) => {
    const before = sample()
    await sleep(ms)
    const free = advance(before, sample())
    const from = sample()
    while (performance.now() - from.time < ms);
    const to = sample()
    probe.stalls.push({ start: from.time, end: to.time })
    const blocked = advance(from, to)
    await sleep(300)
    const ratio = (key) =>
      free[key] > 0 ? blocked[key] / blocked.wallMs / (free[key] / free.wallMs) : null
    return { free, blocked, emulatedRatio: ratio('emulatedMs'), framesRatio: ratio('frames') }
  }

  const analyse = (source, width, height) => {
    const canvas = new OffscreenCanvas(width, height)
    const context = canvas.getContext('2d', { willReadFrequently: true })
    context.drawImage(source, 0, 0, width, height)
    const pixels = new Uint32Array(context.getImageData(0, 0, width, height).data.buffer)
    const counts = new Map()
    let hash = 0x811c9dc5
    for (const pixel of pixels) {
      counts.set(pixel, (counts.get(pixel) ?? 0) + 1)
      hash = Math.imul(hash ^ pixel, 0x01000193)
    }
    return {
      width,
      height,
      colours: counts.size,
      // Spreading the counts into Math.max overflows the stack for colourful pictures.
      largestShare: counts.values().reduce((most, count) => Math.max(most, count), 0) / pixels.length,
      hash: hash >>> 0,
    }
  }
  probe.canvas = () =>
    new Promise((ok, fail) =>
      requestAnimationFrame(() => {
        try {
          ok(analyse(document.querySelector('#screen'), 480, 272))
        } catch (error) {
          fail(error)
        }
      }),
    )
  probe.image = async (base64) => {
    const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))
    const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }))
    return analyse(image, image.width, image.height)
  }
  window.probe = probe
}

async function measure(page, options, result) {
  await page.waitForFunction(
    () => ['started', 'error', 'exited'].includes(window.ripple?.phase),
    null,
    { timeout: options.startTimeout * 1000, polling: 100 },
  ).catch((error) => {
    if (error.name !== 'TimeoutError') throw error
    throw Error(`The program did not start within ${options.startTimeout} s.`)
  })
  if ((await page.evaluate(() => ripple.phase)) !== 'started')
    throw Error('The program ended or failed before the measurements.')
  if (!(await page.evaluate(() => ripple.stats())))
    throw Error('The core reported "started" without sharing its memory.')

  await page.waitForTimeout(settleMs)
  result.run = await page.evaluate((ms) => probe.run(ms), options.seconds * 1000)
  result.run.fps = (result.run.frames * 1000) / result.run.wallMs
  result.run.speed = result.run.emulatedMs / result.run.wallMs

  result.stalls = []
  for (let i = 0; i < stallCount; i++)
    result.stalls.push(await page.evaluate((ms) => probe.stall(ms), stallMs))
  result.quietEnd = await page.evaluate(() => performance.now())

  // Reading pixels is slow enough to disturb the page, so it comes last.
  result.captures = []
  for (let i = 0; i < 3; i++) {
    if (i) await page.waitForTimeout(350)
    result.captures.push(await page.evaluate(() => probe.canvas()))
  }
  result.changed = new Set(result.captures.map(({ hash }) => hash)).size > 1

  const box = await page.locator('#screen').boundingBox()
  const png = await page.screenshot({ clip: box, timeout: 10000 })
  if (options.screenshot) await writeFile(options.screenshot, png)
  // Inset the clip: the rounded corners would add the page's own colours.
  const inset = 12
  const inner = await page.screenshot({
    clip: {
      x: box.x + inset,
      y: box.y + inset,
      width: box.width - inset * 2,
      height: box.height - inset * 2,
    },
    timeout: 10000,
  })
  result.shown = await page.evaluate((data) => probe.image(data), inner.toString('base64'))
}

async function collect(page, result) {
  const state = await page.evaluate(async () => {
    await new Promise((ok) => setTimeout(ok, 100)) // Long tasks are reported late.
    return {
      phase: ripple.phase,
      startedAt: ripple.startedAt,
      errors: ripple.errors,
      log: ripple.log,
      stats: ripple.stats(),
      sound: ripple.sound && {
        state: ripple.sound.context.state,
        rate: ripple.sound.context.sampleRate,
        latencyMs: (ripple.sound.context.baseLatency + ripple.sound.context.outputLatency) * 1000,
      },
      longtasks: probe.longtasks,
      stalls: probe.stalls,
    }
  })
  Object.assign(result, { phase: state.phase, log: state.log, stats: state.stats, sound: state.sound })
  result.errors.push(...state.errors.map((text) => `core: ${text}`))
  const quietStart = state.startedAt === null ? Infinity : state.startedAt + settleMs
  result.longtasks = state.longtasks.map(({ start, ms }) => {
    const end = start + ms
    const stalled = state.stalls.some((stall) => start < stall.end && end > stall.start)
    const kind = stalled
      ? 'deliberate stall'
      : start < quietStart
        ? 'startup'
        : start >= (result.quietEnd ?? Infinity)
          ? 'pixel checks'
          : 'unexpected'
    return { start, ms, kind }
  })
}

function judge(result, options) {
  const failures = []
  if (result.fatal) failures.push(result.fatal)
  if (result.errors.length) failures.push(`${result.errors.length} error(s) were reported`)
  if (result.phase === 'exited') failures.push('the program ended during the check')
  if (['stopped', 'error'].includes(result.stats?.state))
    failures.push(`the core reports the state "${result.stats.state}"`)
  const unexpected = (result.longtasks ?? []).filter(({ kind }) => kind === 'unexpected')
  if (unexpected.length) failures.push(`${unexpected.length} long task(s) blocked the page`)
  if (result.fatal) return failures

  if (result.captures.some(({ colours }) => colours < 2))
    failures.push('the canvas is one flat colour')
  if (result.shown.colours < 2) failures.push('Chrome shows the canvas as one flat colour')
  if (options.animated && !result.changed) failures.push('the picture does not change')
  result.stalls.forEach(({ emulatedRatio }, i) => {
    if (emulatedRatio === null) failures.push(`emulated time stood still before stall ${i + 1}`)
    else if (emulatedRatio < minStallRatio)
      failures.push(`emulated time fell to ${percent(emulatedRatio)} during stall ${i + 1}`)
  })
  return failures
}

const percent = (value) => (value === null ? 'n/a' : `${(value * 100).toFixed(0)}%`)
const spread = (values) =>
  values
    ? `median ${values.median.toFixed(1)}, p95 ${values.p95.toFixed(1)}, ` +
      `max ${values.max.toFixed(1)} ms (${values.count})`
    : 'no samples'

function report(result) {
  const lines = [
    `Chrome      ${result.chrome ?? 'did not start'}${result.headed ? '' : ' (headless)'}`,
    `WebGL       ${result.renderer ?? 'unavailable'}${result.software ? '  ** SOFTWARE, NOT THE GPU **' : ''}`,
    `Load        ${result.load.map((value) => value.toFixed(1)).join(' to ')} (1 min average)`,
  ]
  const { run, captures, shown, stalls } = result
  if (run)
    lines.push(
      `Speed       ${run.fps.toFixed(1)} fps, ${run.speed.toFixed(3)} emulated ms per ms` +
        ` over ${(run.wallMs / 1000).toFixed(1)} s`,
      `Frame gaps  ${spread(run.frameGaps)}`,
      `Ping delay  ${spread(run.pings)}`,
    )
  if (run && result.sound)
    lines.push(
      `Sound       ${result.sound.state}, ${result.sound.rate} Hz, ${result.stats.soundUnderruns} gaps in all` +
        ` (${run.soundUnderruns} while measuring), loudest sample ${result.stats.soundPeak}`,
    )
  stalls?.forEach(({ free, blocked, emulatedRatio, framesRatio }, i) =>
    lines.push(
      `Stall ${i + 1}     emulated ${percent(emulatedRatio)}` +
        ` (${blocked.emulatedMs} of ${free.emulatedMs} ms),` +
        ` frames ${percent(framesRatio)} (${blocked.frames} of ${free.frames})`,
    ),
  )
  if (shown)
    lines.push(
      `Picture     ${captures.map(({ colours }) => colours).join(', ')} colours in the canvas,` +
        ` ${shown.colours} as shown; largest covers ${percent(captures[0].largestShare)};` +
        ` ${result.changed ? 'changes' : 'does not change'}`,
    )
  if (result.longtasks?.length)
    lines.push(
      `Long tasks  ${result.longtasks.map(({ ms, kind }) => `${ms.toFixed(0)} ms ${kind}`).join(', ')}`,
    )
  else if (result.longtasks) lines.push('Long tasks  none')
  for (const text of result.errors) lines.push(`Error       ${text}`)
  for (const text of result.warnings) lines.push(`Warning     ${text}`)
  if (result.failures.length && result.log?.length)
    lines.push('Last core log lines:', ...result.log.slice(-15).map((line) => `  ${line.slice(0, 200)}`))
  lines.push(result.failures.length ? `FAIL: ${result.failures.join('; ')}` : 'PASS')
  return lines.join('\n')
}

async function check(options, result, own) {
  own.site = await serve({ fixtures: Boolean(options.core?.startsWith('/fixtures/')) })
  // Playwright gives every launch a new temporary profile and deletes it afterwards.
  own.browser = await chromium.launch({
    channel: 'chrome',
    headless: !options.headed,
    // Opening a file through automation is not a user gesture, which sound needs.
    args: ['--autoplay-policy=no-user-gesture-required', ...(process.platform === 'darwin' ? ['--use-angle=metal'] : [])],
    timeout: 20000,
  })
  result.chrome = own.browser.version()
  const page = await own.browser.newPage({ viewport: { width: 1280, height: 860 } })

  page.on('console', (message) => {
    const { url, lineNumber } = message.location()
    const text = `console: ${message.text()}${url ? ` (${url}:${lineNumber + 1})` : ''}`
    if (message.type() === 'error') result.errors.push(text)
    else if (message.type() === 'warning') result.warnings.push(text)
  })
  page.on('pageerror', (error) => {
    // An error passed up from a nested worker arrives a second time as "null".
    const text = error.stack || error.message
    result.errors.push(`page: ${text === 'null' ? 'null (passed up from a nested worker)' : text}`)
  })
  page.on('requestfailed', (request) =>
    result.errors.push(`request: ${request.url()} ${request.failure()?.errorText}`),
  )
  const crashed = new Promise((_, fail) => page.on('crash', () => fail(Error('The page crashed.'))))
  crashed.catch(() => {})

  await page.addInitScript(instrument)
  if (options.inject) await page.addInitScript({ path: options.inject })
  const query = new URLSearchParams({ cpu: options.cpu })
  if (options.core) query.set('core', options.core)
  if (options.unthrottled) query.set('unthrottled', '1')
  await page.goto(`${own.site.url}?${query}`, { timeout: 10000 })
  result.renderer = await page.evaluate(() => probe.gpu())
  result.software = /swiftshader|llvmpipe|software|basic render/i.test(result.renderer ?? '')
  try {
    if (!(await page.evaluate(() => crossOriginIsolated)))
      throw Error('The page is not cross-origin isolated.')
    await page.setInputFiles('#file', options.file)
    await Promise.race([measure(page, options, result), crashed])
  } catch (error) {
    result.fatal = error.message
  }
  await Promise.race([collect(page, result), crashed])
}

const within = (promise, ms, message) => {
  let timer
  const late = new Promise((_, fail) => (timer = setTimeout(() => fail(Error(message)), ms)))
  return Promise.race([promise, late]).finally(() => clearTimeout(timer))
}

async function close(own) {
  own.site?.server.closeAllConnections()
  own.site?.server.close()
  // Playwright also kills Chrome when this process exits, should closing hang.
  if (own.browser) await within(own.browser.close(), 5000, 'Chrome did not close').catch(() => {})
}

let options
try {
  options = parse()
  if (!(await stat(options.file)).isFile()) throw Error(`${options.file} is not a file.`)
} catch (error) {
  console.error(`${error.message}\n\n${usage}`)
  process.exit(2)
}

const own = {}
const result = {
  file: options.file,
  options: { cpu: options.cpu, unthrottled: Boolean(options.unthrottled), core: options.core },
  headed: Boolean(options.headed),
  load: [loadavg()[0]],
  errors: [],
  warnings: [],
}
for (const signal of ['SIGINT', 'SIGTERM'])
  process.once(signal, () => close(own).finally(() => process.exit(130)))
const limit = options.startTimeout + options.seconds + 25
try {
  await within(check(options, result, own), limit * 1000, `The check took longer than ${limit} s.`)
} catch (error) {
  result.fatal ??= error.message
} finally {
  await close(own)
}
result.load.push(loadavg()[0])
result.failures = judge(result, options)
result.passed = !result.failures.length
console.log(report(result))
if (options.json) await writeFile(options.json, JSON.stringify(result, null, 2) + '\n')
process.exit(result.passed ? 0 : 1)
