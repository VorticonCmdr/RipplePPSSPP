// Compare pictures and sound in Chrome with native PPSSPP at the same emulated moments.
// A graphics dump (.ppdmp) is a recorded frame: lab/dumps.mjs makes them.
//   node checks/pictures.mjs [--at 2.5,10] [--press list|@file] [--realtime] [--save dir] [--build dir] [program ...]
// Needs build/web and build/native-gl. Native OpenGL is the reference. --press takes the format of
// headless --press: SECONDS:BUTTONS:DURATION,... Both PSPs are switched on at the same date, because
// games use it for random numbers.
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { cpus, tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { parseArgs, promisify } from 'node:util'
import { chromium } from 'playwright-core'
import { clock, eventsFromPresses, readPresses } from '../lab/input.mjs'
import { serve } from '../web/serve.js'

const root = resolve(import.meta.dirname, '..')
const demos = join(root, 'vendor/ppsspp/pspautotests/demos')
const headless = join(root, 'build/native-gl/PPSSPPHeadless')
const defaults = `cube.pbp cubevfpu.prx envmap.pbp lights.pbp blend.pbp morphskin.pbp reflection.pbp
  shadowprojection.elf splinesurface.pbp rendertarget.elf 3dstudio.prx text.pbp clut.pbp
  sprite.pbp celshading.pbp polyphonic.elf`.split(/\s+/).map((name) => join(demos, name))
const tolerance = 8 // A channel may differ by this much before a pixel counts as different.
const maxShare = 0.005
const maxSoundStep = 1 // Out of 32768. Decoded music is rounded differently on other processors.

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    at: { type: 'string', default: '2.5' },
    press: { type: 'string', default: '' },
    realtime: { type: 'boolean', default: false }, // Keep the speed limit, as for a player
    save: { type: 'string' },
    build: { type: 'string' }, // Another folder than build/web
  },
})
const files = positionals.length ? positionals.map((name) => resolve(name)) : defaults
const times = values.at.split(',').map(Number)
if (times.some((time, i) => !(time > (times[i - 1] ?? 0)))) throw Error('--at needs rising times in emulated seconds.')
const presses = await readPresses(values.press)
const end = times.at(-1)
// Emulation may start slowly, and the machine may be busy.
const limit = (end * 2 + 40) * 1000

const run = promisify(execFile)
const temporary = await mkdtemp(join(tmpdir(), 'ripple-pictures-'))
const clockLibrary = join(temporary, 'clock.dylib')
await run('cc', ['-dynamiclib', '-O1', '-o', clockLibrary, join(root, 'checks/fixtures/clock.c')])
if (values.save) await mkdir(values.save, { recursive: true })

const isDump = (file) => file.endsWith('.ppdmp')

async function native(file) {
  const folder = await mkdtemp(join(temporary, 'native-'))
  const picture = (time) => join(folder, `${time}.png`)
  // Each run needs a memory stick of its own: what one creates changes what the game does in the other.
  const run_ = (memstick, extra) =>
    // A demo that is stopped by a time limit exits with an error, so only its files count.
    run(headless, ['--graphics=opengl', '--cpu=ir', `--memstick=${join(folder, memstick)}`, ...extra,
      ...(presses ? [`--press=${presses}`] : []), `--timeout-wall=${limit / 1000}`, file], {
        timeout: limit + 5000, env: { ...process.env, DYLD_INSERT_LIBRARIES: clockLibrary, RIPPLE_CLOCK: String(clock) },
      }).catch(() => {})
  const last = [`--stencil-save=${join(folder, 'stencil')}`, `--screenshot-save=${join(folder, 'end.png')}`]
  // A dump plays once, here and in Chrome, and is captured at its end.
  if (isDump(file)) await run_('b', last)
  else await Promise.all([
    run_('a', [`--screenshot-at=${times.map((time) => `${time}:${picture(time)}`).join()}`,
      `--dump-audio=${join(folder, 'sound.wav')}`, `--timeout-emulated=${end + 0.3}`]),
    // The stencil is saved where the run ends, and only together with a picture.
    run_('b', [...last, `--timeout-emulated=${end}`]),
  ])
  const base64 = async (path) => (await readFile(path)).toString('base64')
  return {
    pictures: isDump(file) ? [await base64(join(folder, 'end.png'))] : await Promise.all(times.map((time) => base64(picture(time)))),
    sound: isDump(file) ? null : await base64(join(folder, 'sound.wav')),
    stencil: await base64(join(folder, 'stencil')).catch(() => null),
  }
}

// Runs in the page.
async function compare({ pictures, sound, stencil, tolerance }) {
  const decode = (base64) => Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))
  const encode = async (rgba) => {
    const canvas = new OffscreenCanvas(480, 272)
    canvas.getContext('2d').putImageData(new ImageData(rgba, 480, 272), 0, 0)
    const bytes = new Uint8Array(await (await canvas.convertToBlob()).arrayBuffer())
    return btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''))
  }
  const results = []
  for (const [i, { bgra, stride, at }] of ripple.captures.entries()) {
    const image = await createImageBitmap(new Blob([decode(pictures[i])], { type: 'image/png' }))
    const context = new OffscreenCanvas(480, 272).getContext('2d')
    context.drawImage(image, 0, 0)
    const reference = context.getImageData(0, 0, 480, 272).data
    const chrome = new Uint8ClampedArray(480 * 272 * 4)
    let any = 0, share = 0, max = 0
    for (let y = 0; y < 272; y++)
      for (let x = 0; x < 480; x++) {
        const from = (y * stride + x) * 4
        const to = (y * 480 + x) * 4
        chrome.set([bgra[from + 2], bgra[from + 1], bgra[from], 255], to)
        const d = Math.max(...[0, 1, 2].map((c) => Math.abs(chrome[to + c] - reference[to + c])))
        if (d) any++
        if (d > tolerance) share++
        if (d > max) max = d
      }
    results.push({
      at, any: any / 130560, share: share / 130560, max,
      colours: new Set(new Uint32Array(reference.buffer)).size,
      png: await encode(chrome),
    })
  }

  // A WAV file with a 44-byte header. The native run goes on a little longer.
  const wave = sound ? decode(sound) : new Uint8Array(44)
  const expected = new Int16Array(wave.buffer, 44, (wave.length - 44) >> 1)
  const heard = ripple.captures.at(-1).sound ?? []
  const length = Math.min(expected.length, heard.length)
  let first = -1, loudest = 0, audible = 0, worst = 0
  for (let i = 0; i < length; i++) {
    if (heard[i] !== expected[i]) {
      if (first < 0) first = i
      worst = Math.max(worst, Math.abs(heard[i] - expected[i]))
    }
    if (expected[i]) audible++
    loudest = Math.max(loudest, Math.abs(expected[i]))
  }

  let mask = null
  if (stencil) {
    // Two u32 for the size, then a byte per pixel from the top.
    const bytes = decode(stencil)
    const [width, height] = new Uint32Array(bytes.buffer, 0, 2)
    const got = ripple.stencil
    if (!got?.bytes) mask = { failed: true }
    else {
      let different = 0, used = 0
      for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++) {
          const value = got.bytes[(got.flipped ? got.height - 1 - y : y) * got.width + x]
          const reference = bytes[8 + y * width + x]
          if (value !== reference) different++
          if (reference) used++
        }
      mask = { different: different / (width * height), used: used / (width * height) }
    }
  }
  return { pictures: results, stencil: mask,
    sound: { seconds: length / 88200, first: first < 0 ? null : first / 88200, worst, loudest, audible: audible / length } }
}

async function check(browser, url, file) {
  const name = basename(file)
  const context = await browser.newContext()
  try {
    const page = await context.newPage()
    await page.addInitScript((options) => (window.rippleOptions = options), {
      unthrottled: !values.realtime,
      lab: { captures: isDump(file) ? '1' : times.join(), clock, ...(presses && { events: eventsFromPresses(presses) }) },
    })
    const chrome = async () => {
      await page.goto(url)
      await page.setInputFiles('#file', file)
      const begin = Date.now()
      await page.waitForFunction(() => ripple.stencil || ripple.errors.length || ripple.phase === 'exited', null, { timeout: limit })
      return Date.now() - begin
    }
    const [reference, wallMs] = await Promise.all([native(file), chrome()])
    if (!(await page.evaluate(() => Boolean(ripple.stencil))))
      throw Error((await page.evaluate(() => ripple.errors.join('; '))) || 'the program ended early')
    const result = await page.evaluate(compare, { ...reference, tolerance })
    if (values.save)
      for (const [i, { png }] of result.pictures.entries()) {
        await writeFile(join(values.save, `${name}.${times[i]}.chrome.png`), Buffer.from(png, 'base64'))
        await writeFile(join(values.save, `${name}.${times[i]}.native.png`), Buffer.from(reference.pictures[i], 'base64'))
      }
    const failures = []
    if (result.pictures.some(({ colours }) => colours < 2)) failures.push('a reference picture is one flat colour')
    if (result.pictures.some(({ share }) => share > maxShare)) failures.push('PICTURE')
    if (result.sound.worst > maxSoundStep) failures.push('SOUND')
    if (result.stencil?.failed || result.stencil?.different > maxShare) failures.push('STENCIL')
    return { name, ...result, wallMs, failures }
  } catch (error) {
    return { name, failures: [error.message.split('\n')[0]] }
  } finally {
    await context.close()
  }
}

const site = await serve({ builds: values.build ? { b: resolve(values.build) } : {} })
const browser = await chromium.launch({
  channel: 'chrome',
  args: ['--autoplay-policy=no-user-gesture-required', ...(process.platform === 'darwin' ? ['--use-angle=metal'] : [])],
})
const results = []
try {
  const queue = [...files]
  const work = async () => {
    while (queue.length) results.push(await check(browser, site.url + (values.build ? 'b/' : ''), queue.shift()))
  }
  await Promise.all(Array.from({ length: Math.min(3, Math.ceil(cpus().length / 4)) }, work))
} finally {
  await browser.close()
  site.server.close()
  await rm(temporary, { recursive: true, force: true })
}

const percent = (value) => `${(value * 100).toFixed(2)}%`
for (const { name, pictures, sound, stencil, wallMs, failures } of results.sort((a, b) => a.name.localeCompare(b.name))) {
  console.log(`${name}${wallMs ? `  (${(wallMs / 1000).toFixed(0)} s in Chrome)` : ''}  ${failures.length ? 'FAIL: ' + failures.join(', ') : 'ok'}`)
  for (const { at, share, any, max } of pictures ?? [])
    console.log(`  ${isDump(name) ? '  at end' : `${String(at).padStart(6)} s`}  ${any ? `${percent(any)} of pixels differ, by ${max}/255 at most, ${percent(share)} by more than ${tolerance}` : 'identical picture'}`)
  if (sound?.seconds)
    console.log(`  sound     ${sound.first === null ? 'identical' : `differs from ${sound.first.toFixed(3)} s on, by ${sound.worst} at most`}` +
      ` over ${sound.seconds.toFixed(1)} s, loudest ${sound.loudest}, ${percent(sound.audible)} not silent`)
  if (stencil)
    console.log(`  stencil   ${stencil.failed ? 'could not be read' : `${percent(stencil.different)} differs, ${percent(stencil.used)} not zero`}`)
}
const failed = results.filter(({ failures }) => failures.length).length
console.log(failed ? `FAIL: ${failed} of ${results.length}` : `PASS: ${results.length} program(s)`)
process.exit(failed ? 1 : 0)
