// Compare the picture in Chrome with native PPSSPP, pixel by pixel, at the same emulated moment.
//   node checks/pictures.mjs [--at 2.5] [--save dir] [program ...]
// Needs build/web and build/native-gl. Native OpenGL is the reference. The native software renderer
// is reported too, because it shows how much two correct renderers differ.
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { cpus, tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { parseArgs, promisify } from 'node:util'
import { chromium } from 'playwright-core'
import { serve } from '../web/serve.js'

const root = resolve(import.meta.dirname, '..')
const demos = join(root, 'vendor/ppsspp/pspautotests/demos')
const headless = join(root, 'build/native-gl/PPSSPPHeadless')
const defaults = `cube.pbp cubevfpu.prx envmap.pbp lights.pbp blend.pbp morphskin.pbp reflection.pbp
  shadowprojection.elf splinesurface.pbp rendertarget.elf 3dstudio.prx text.pbp clut.pbp
  sprite.pbp celshading.pbp`.split(/\s+/).map((name) => join(demos, name))
// A channel may differ by this much before a pixel counts as different.
const tolerance = 8
const maxShare = 0.005

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { at: { type: 'string', default: '2.5' }, save: { type: 'string' } },
})
const files = positionals.length ? positionals.map((name) => resolve(name)) : defaults
const at = Number(values.at)
if (!(at > 0)) throw Error('--at must be a positive number of emulated seconds')

const run = promisify(execFile)
const temporary = await mkdtemp(join(tmpdir(), 'ripple-pictures-'))
if (values.save) await mkdir(values.save, { recursive: true })

async function native(file, graphics) {
  const folder = await mkdtemp(join(temporary, 'native-'))
  const png = join(folder, 'picture.png')
  // A demo that ends by timeout exits with an error, so only the picture counts.
  await run(headless, [`--graphics=${graphics}`, '--cpu=ir', `--memstick=${folder}`, `--screenshot-at=${at}:${png}`,
    `--timeout-emulated=${at + 0.3}`, '--timeout-wall=40', file], { timeout: 45000 }).catch(() => {})
  return (await readFile(png)).toString('base64')
}

// Runs in the page. All pictures become 480x272 RGBA.
async function compare({ gl, software, tolerance }) {
  const decode = async (base64) => {
    const image = await createImageBitmap(await (await fetch('data:image/png;base64,' + base64)).blob())
    const context = new OffscreenCanvas(480, 272).getContext('2d')
    context.drawImage(image, 0, 0)
    return context.getImageData(0, 0, 480, 272).data
  }
  const { bgra, stride } = ripple.capture
  const chrome = new Uint8ClampedArray(480 * 272 * 4)
  for (let y = 0; y < 272; y++)
    for (let x = 0; x < 480; x++) {
      const from = (y * stride + x) * 4
      chrome.set([bgra[from + 2], bgra[from + 1], bgra[from], 255], (y * 480 + x) * 4)
    }
  const difference = (a, b, tolerance) => {
    let different = 0, any = 0, max = 0
    for (let i = 0; i < a.length; i += 4) {
      const d = Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2]))
      if (d) any++
      if (d > tolerance) different++
      if (d > max) max = d
    }
    return { any: any / (a.length / 4), share: different / (a.length / 4), max }
  }
  const reference = await decode(gl)
  const plain = await decode(software)
  const colours = new Set(new Uint32Array(reference.buffer)).size
  const canvas = new OffscreenCanvas(480, 272)
  canvas.getContext('2d').putImageData(new ImageData(chrome, 480, 272), 0, 0)
  const bytes = new Uint8Array(await (await canvas.convertToBlob()).arrayBuffer())
  return {
    colours,
    chrome: difference(chrome, reference, tolerance),
    software: difference(plain, reference, tolerance),
    png: btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join('')),
  }
}

async function check(browser, url, file) {
  const name = basename(file)
  const page = await browser.newPage()
  try {
    const [gl, software] = await Promise.all([native(file, 'opengl'), native(file, 'software')])
    await page.goto(`${url}?capture=${at * 1000}`)
    await page.setInputFiles('#file', file)
    await page.waitForFunction(() => ripple.capture || ripple.errors.length || ripple.phase === 'exited', null, { timeout: 40000 })
    if (!(await page.evaluate(() => Boolean(ripple.capture))))
      throw Error((await page.evaluate(() => ripple.errors.join('; '))) || 'the program ended early')
    const result = await page.evaluate(compare, { gl, software, tolerance })
    if (values.save)
      await Promise.all(Object.entries({ native: gl, software, chrome: result.png }).map(([kind, data]) =>
        writeFile(join(values.save, `${name}.${kind}.png`), Buffer.from(data, 'base64'))))
    const failed = result.colours < 2 ? 'reference is one flat colour' : result.chrome.share > maxShare ? 'DIFFERENT' : ''
    return { name, ...result, failed }
  } catch (error) {
    return { name, failed: error.message.split('\n')[0] }
  } finally {
    await page.close()
  }
}

const site = await serve()
const browser = await chromium.launch({ channel: 'chrome', args: process.platform === 'darwin' ? ['--use-angle=metal'] : [] })
const results = []
try {
  const queue = [...files]
  const work = async () => {
    while (queue.length) results.push(await check(browser, site.url, queue.shift()))
  }
  await Promise.all(Array.from({ length: Math.min(3, Math.ceil(cpus().length / 4)) }, work))
} finally {
  await browser.close()
  site.server.close()
  await rm(temporary, { recursive: true, force: true })
}

const percent = ({ share, any, max }) => `${(share * 100).toFixed(2)}% (${(any * 100).toFixed(1)}% at all, max ${max})`
console.log(`Pixels that differ from native OpenGL by more than ${tolerance}/255, at ${at} emulated seconds`)
for (const result of results.sort((a, b) => a.name.localeCompare(b.name)))
  console.log(`${result.name.padEnd(22)} ${result.chrome
    ? `Chrome ${percent(result.chrome).padEnd(36)} native software ${percent(result.software)}` : ''} ${result.failed}`)
const failed = results.filter((result) => result.failed).length
console.log(failed ? `FAIL: ${failed} of ${results.length}` : `PASS: ${results.length} pictures`)
process.exit(failed ? 1 : 0)
