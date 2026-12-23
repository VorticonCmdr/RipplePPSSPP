// Test saves in Chrome the way a player uses them: save states, a game's own save, a closed tab, two tabs,
// a full disk, export and import, and wrong files.
//   node checks/saves.mjs [--shots dir]
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { chromium } from 'playwright-core'
import { serve } from '../web/serve.js'
import { readZip } from '../web/zip.js'

const { values } = parseArgs({ options: { shots: { type: 'string' } } })
const programs = resolve(import.meta.dirname, '../vendor/ppsspp/pspautotests')
const cube = join(programs, 'demos/cube.pbp')
const saver = join(programs, 'tests/utility/savedata/loaddata.prx')
const temporary = await mkdtemp(join(tmpdir(), 'ripple-saves-'))
if (values.shots) await mkdir(values.shots, { recursive: true })

const site = await serve({ fixtures: true })
const browser = await chromium.launch({
  channel: 'chrome',
  args: ['--autoplay-policy=no-user-gesture-required', ...(process.platform === 'darwin' ? ['--use-angle=metal'] : [])],
})

async function visit(context, file, query = '') {
  const page = await context.newPage()
  await page.goto(site.url + query)
  if (file) {
    await page.setInputFiles('#file', file)
    await page.waitForFunction(() => ripple.phase === 'started' || ripple.errors.length, null, { timeout: 30000 })
  }
  return page
}
const time = (page) => page.evaluate(() => ripple.stats().emulatedMs)
const until = (page, ms) => page.waitForFunction((ms) => ripple.stats().emulatedMs > ms, ms, { timeout: 30000 })
const message = (page, text) =>
  page.waitForFunction((text) => document.querySelector('#savesMessage').textContent.includes(text), text, { timeout: 10000 })
const shot = (page, name) => values.shots && page.screenshot({ path: join(values.shots, `${name}.png`) })
// Everything in the browser's storage, with a hash of each file.
const stored = (page) =>
  page.evaluate(async () => {
    const files = {}
    const walk = async (directory, prefix) => {
      for await (const [name, handle] of directory.entries())
        if (handle.kind === 'directory') await walk(handle, `${prefix}${name}/`)
        else {
          const hash = await crypto.subtle.digest('SHA-1', await (await handle.getFile()).arrayBuffer())
          files[prefix + name] = Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('')
        }
    }
    await walk(await navigator.storage.getDirectory(), '')
    return files
  })
const settled = async (page) => {
  await page.waitForTimeout(700)
  return stored(page)
}

async function states() {
  const context = await browser.newContext({ acceptDownloads: true })
  let page = await visit(context, cube)
  await until(page, 1500)
  await page.click('#saves')
  await page.waitForFunction(() => Atomics.load(ripple.input, 3) === 1)
  await page.waitForTimeout(100)
  const opened = await time(page)
  await page.waitForTimeout(400)
  assert((await time(page)) - opened < 50, 'the game must rest while the saves are open')
  assert.equal(await page.locator('#slots li').count(), 5)
  assert(await page.locator('#import').isDisabled(), 'no import into an open game')
  await page.click('[aria-label="Save slot 1"]')
  await message(page, 'Saved.')
  await page.locator('#slots li:first-child img').waitFor({ timeout: 5000 })
  const colours = await page.evaluate(async () => {
    const image = document.querySelector('#slots img')
    await image.decode()
    const context = new OffscreenCanvas(480, 272).getContext('2d')
    context.drawImage(image, 0, 0)
    return new Set(new Uint32Array(context.getImageData(0, 0, 480, 272).data.buffer)).size
  })
  assert(colours > 50, 'the picture must show the game')
  const saved = await time(page)
  await shot(page, 'dialog')

  // Replacing needs a second click, and looking away takes the question back.
  await page.click('[aria-label="Save slot 1"]')
  await page.locator('[aria-label="Replace slot 1?"]').waitFor()
  await page.focus('#closeSaves')
  await page.locator('[aria-label="Save slot 1"]').waitFor()
  await page.click('#closeSaves')

  await until(page, saved + 1500)
  await page.click('#saves')
  await page.click('[aria-label="Load slot 1"]')
  await page.waitForFunction(() => !document.querySelector('#savesDialog').open, null, { timeout: 10000 })
  await page.waitForTimeout(300)
  const loaded = await time(page)
  assert(loaded >= saved && loaded < saved + 1200, `loading must go back in time (${saved}, ${loaded})`)
  await until(page, loaded + 500)
  assert.equal(await page.evaluate(() => ripple.phase), 'started', 'the game must run on')

  const second = await visit(context, cube)
  await second.waitForFunction(() => ripple.errors.length, null, { timeout: 10000 })
  assert.match(await second.textContent('#error'), /in use in another tab/)
  await second.close()

  const before = await settled(page)
  const state = Object.keys(before).find((path) => path.endsWith('_0.ppst'))
  assert(state, 'the state must be in storage')
  await page.close()

  page = await visit(context, cube)
  await page.click('#saves')
  await page.click('[aria-label="Load slot 1"]')
  await page.waitForFunction(() => !document.querySelector('#savesDialog').open, null, { timeout: 10000 })
  await page.waitForTimeout(300)
  assert((await time(page)) >= saved, 'the state must work after closing the tab')
  assert.equal((await settled(page))[state], before[state])
  await page.reload()

  await page.click('#saves')
  await shot(page, 'idle')
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#export')])
  const zip = join(temporary, 'export.zip')
  await download.saveAs(zip)
  const entries = await readZip(new Blob([await readFile(zip)]))
  assert.equal(entries.length, Object.keys(before).length)
  await Promise.all(entries.map((entry) => entry.read()))
  await context.close()

  // A new browser profile: nothing there until the import.
  const other = await browser.newContext()
  page = await visit(other)
  await page.click('#saves')
  await page.waitForFunction(() => document.querySelector('#stick').textContent === 'No saves yet')
  const damaged = Buffer.from(await readFile(zip))
  damaged[damaged.length >> 1] ^= 0xff
  const bad = join(temporary, 'damaged.zip')
  await writeFile(bad, damaged)
  await page.setInputFiles('#backup', bad)
  await message(page, 'damaged')
  assert.deepEqual(await stored(page), {}, 'a damaged file must change nothing')
  await page.setInputFiles('#backup', zip)
  await page.click('#doImport')
  await message(page, 'Imported.')
  assert.deepEqual(await stored(page), before, 'the import must bring back the same files')
  await page.setInputFiles('#backup', zip)
  await page.waitForFunction(() => /replaces \d+ that/.test(document.querySelector('#importText').textContent))
  await shot(page, 'import')
  await page.click('#cancelImport')
  await page.click('#closeSaves')
  await page.setInputFiles('#file', cube)
  await page.waitForFunction(() => ripple.phase === 'started', null, { timeout: 30000 })
  await page.click('#saves')
  await page.click('[aria-label="Load slot 1"]')
  await page.waitForFunction(() => !document.querySelector('#savesDialog').open, null, { timeout: 10000 })
  await other.close()
  return 'save, picture, load, second tab, closed tab, export, import'
}

// A PSP program that saves through the system's own dialog functions.
async function gameSave() {
  const context = await browser.newContext()
  let page = await visit(context, saver)
  await page.waitForFunction(() => ripple.phase === 'exited' || ripple.stats().emulatedMs > 8000, null, { timeout: 30000 })
  const files = await settled(page)
  const saves = Object.keys(files).filter((path) => path.includes('/SAVEDATA/'))
  assert(saves.length >= 2, `a game's save must be stored: ${saves}`)
  await page.close()
  page = await visit(context)
  assert.deepEqual(await stored(page), files)
  await context.close()
  return `${saves.length} files of a game's own save survive a closed tab`
}

async function fullDisk() {
  const context = await browser.newContext()
  const page = await visit(context, cube, '?core=/fixtures/full-disk.js')
  await page.click('#saves')
  await page.click('[aria-label="Save slot 1"]')
  await page.waitForFunction(() => !document.querySelector('#error').hidden, null, { timeout: 10000 })
  assert.match(await page.textContent('#error'), /not stored.*full/)
  assert.match(await page.textContent('#savesMessage'), /could not be stored/)
  await context.close()
  return 'a full disk is reported'
}

async function wrongFiles() {
  const context = await browser.newContext()
  const page = await visit(context)
  await writeFile(join(temporary, 'photo.iso'), 'not a disc')
  await page.setInputFiles('#file', join(temporary, 'photo.iso'))
  await page.waitForFunction(() => /not a PSP game/.test(document.querySelector('#error').textContent))
  // The page is still usable without a reload.
  await page.setInputFiles('#file', cube)
  await page.waitForFunction(() => ripple.phase === 'started', null, { timeout: 30000 })
  assert(await page.locator('#error').isHidden())
  await context.close()
  return 'a wrong file is explained, and another one can be opened right away'
}

let failed = false
try {
  for (const pair of [[states, gameSave], [fullDisk, wrongFiles]])
    for (const [i, result] of (await Promise.allSettled(pair.map((test) => test()))).entries()) {
      failed ||= result.status === 'rejected'
      console.log(result.status === 'fulfilled' ? `ok    ${result.value}` : `FAIL  ${pair[i].name}: ${result.reason.stack}`)
    }
} finally {
  await browser.close()
  site.server.close()
  await rm(temporary, { recursive: true, force: true })
}
console.log(failed ? 'FAIL' : 'PASS')
process.exit(failed ? 1 : 0)
