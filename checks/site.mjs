// Check build/site the way GitHub Pages would serve it: from a subfolder, compressed and without the headers
// for cross-origin isolation. Run `python3 build.py site` first.
import { createHash } from 'node:crypto'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { extname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import { chromium } from 'playwright-core'

const project = resolve(fileURLToPath(import.meta.url), '../..')
const root = join(project, 'build/site')
const program = join(project, 'vendor/ppsspp/pspautotests/demos/cube.pbp')
const fontProgram = join(project, 'vendor/ppsspp/pspautotests/tests/font/glyphs.prx')
const base = '/some/sub/folder/'
const broken = '/some/sub/broken/' // The same site with a service worker that adds nothing.
const sibling = '/some/sub/other.html'
const limitMB = 100
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
}
const unsafe = /\.(iso|cso|chd|pbp|elf|prx|bin|zip|7z|sav|ppst)$|(^|\/)(\.|private|games?\/|PSP\/)/i

const failures = []
function expect(passed, text) {
  console.log(`${passed ? 'ok  ' : 'FAIL'}  ${text}`)
  if (!passed) failures.push(text)
}
const MB = (bytes) => `${(bytes / 1e6).toFixed(2)} MB`

async function load() {
  const files = new Map()
  const entries = await readdir(root, { recursive: true, withFileTypes: true })
  for (const entry of entries.filter((entry) => !entry.isDirectory())) {
    const path = join(entry.parentPath, entry.name)
    const data = await readFile(path)
    const packed = ['.js', '.wasm', '.data', '.pgf', '.css', '.html', '.txt'].includes(extname(path).toLowerCase())
    files.set(relative(root, path).split(sep).join('/'), {
      data,
      gzip: packed ? gzipSync(data) : null,
      tag: `"${createHash('sha1').update(data).digest('hex')}"`,
    })
  }
  return files
}

function checkFiles(files) {
  const names = [...files.keys()]
  const sum = (list, size) => list.reduce((total, name) => total + size(files.get(name)), 0)
  const packed = (file) => (file.gzip ?? file.data).length
  for (const [name, file] of files)
    if (file.data.length > 1e6) console.log(`      ${name}: ${MB(file.data.length)}, ${MB(packed(file))} with gzip`)
  console.log(`      all ${names.length} files: ${MB(sum(names, (file) => file.data.length))}, ${MB(sum(names, packed))} with gzip`)
  const large = names.filter((name) => files.get(name).data.length >= limitMB * 1e6)
  expect(!large.length, `every file is under ${limitMB} MB ${large}`)
  const unwanted = names.filter((name) => unsafe.test(name))
  expect(!unwanted.length, `no game, private or hidden files ${unwanted}`)
  const home = names.filter((name) => files.get(name).data.includes(project))
  expect(!home.length, `no file contains this computer's paths ${home}`)
}

// A plain file server. `log` receives every request it gets.
async function serve(files, log) {
  const server = createServer((req, res) => {
    const path = decodeURIComponent(req.url.split('?')[0])
    const done = (status, headers = {}, body = '') => {
      log.push({ path, status })
      res.writeHead(status, headers).end(body)
    }
    if (path === sibling)
      return done(200, { 'Content-Type': types['.html'] }, '<!doctype html><link rel="icon" href="data:,"><p>Other project')
    const folder = [base, broken].find((folder) => path.startsWith(folder))
    if (!folder) return done(404)
    const name = path.slice(folder.length) || 'index.html'
    if (folder === broken && name === 'sw.js') return done(200, { 'Content-Type': types['.js'] }, 'skipWaiting()')
    const file = files.get(name)
    if (!file) return done(404)
    // What GitHub Pages sends.
    const headers = { ETag: file.tag, 'Cache-Control': 'max-age=600', Vary: 'Accept-Encoding' }
    if (req.headers['if-none-match'] === file.tag) return done(304, headers)
    headers['Content-Type'] = types[extname(name).toLowerCase()] ?? 'application/octet-stream'
    if (file.gzip && /\bgzip\b/.test(req.headers['accept-encoding'])) headers['Content-Encoding'] = 'gzip'
    const body = headers['Content-Encoding'] ? file.gzip : file.data
    done(200, { ...headers, 'Content-Length': body.length }, body)
  })
  await new Promise((ok, fail) => server.once('error', fail).listen(0, '127.0.0.1', ok))
  return { server, origin: `http://127.0.0.1:${server.address().port}` }
}

async function check(own, files) {
  const log = []
  own.site = await serve(files, log)
  const { origin } = own.site
  own.profile = await mkdtemp(join(tmpdir(), 'ripple-site-'))
  // A profile on disk, because Chrome's caches are part of what is checked.
  own.context = await chromium.launchPersistentContext(own.profile, {
    channel: 'chrome',
    headless: true,
    args: ['--autoplay-policy=no-user-gesture-required', ...(process.platform === 'darwin' ? ['--use-angle=metal'] : [])],
    timeout: 20000,
  })
  const { context } = own
  const requests = []
  const problems = []
  context.on('request', (request) => requests.push(request.url()))
  context.on('weberror', (error) => problems.push(String(error.error())))

  async function open(path) {
    const page = await context.newPage()
    page.loads = 0
    page.from = log.length
    // Counted as requests, because a reload can come before the page has finished loading.
    page.on('request', (request) => (page.loads += request.isNavigationRequest() && request.frame() === page.mainFrame() ? 1 : 0))
    await page.goto(origin + path)
    return page
  }
  const isolated = (page) =>
    page.waitForFunction(() => crossOriginIsolated && window.ripple, null, { timeout: 10000 }).then(() => true, () => false)

  async function play(page, visit) {
    const time = performance.now()
    await page.setInputFiles('#file', program)
    await page
      .waitForFunction(() => ['started', 'error', 'exited'].includes(ripple.phase), null, { timeout: 20000, polling: 20 })
      .catch(() => {})
    const ms = performance.now() - time
    const first = await page.evaluate(() => ({ phase: ripple.phase, errors: ripple.errors, frames: ripple.stats()?.frames }))
    await page.waitForTimeout(1500)
    const frames = (await page.evaluate(() => ripple.stats()?.frames)) - first.frames
    expect(first.phase === 'started' && frames > 10, `${visit}: cube.pbp starts in ${ms.toFixed(0)} ms, then ${frames} frames in 1.5 s ${first.errors}`)
    const fonts = log.slice(page.from).filter(({ path }) => path.endsWith('.pgf'))
    expect(!fonts.length, `${visit}: the large PSP fonts are not downloaded`)
    const core = log.slice(page.from).filter(({ path }) => /\.(wasm|data)$/.test(path))
    console.log(`      core files from the server: ${core.map(({ path, status }) => `${extname(path)} ${status}`).join(', ') || 'none, all cached'}`)
  }

  let page = await open(base)
  expect(await isolated(page), 'first visit: the page becomes isolated')
  await page.waitForTimeout(500)
  expect(page.loads <= 2, `first visit: ${page.loads - 1} extra load(s)`)
  await play(page, 'first visit')
  await page.click('#saves')
  await page.click('[aria-label="Save slot 1"]')
  const saved = page.waitForFunction(() => document.querySelector('#savesMessage').textContent === 'Saved.', null, { timeout: 10000 })
  expect(await saved.then(() => true, () => false), 'first visit: a save state is stored')
  await page.close()

  page = await open(base)
  expect((await isolated(page)) && page.loads === 1, `second visit: isolated with ${page.loads - 1} extra loads`)
  await play(page, 'second visit')
  await page.click('#saves')
  await page.click('[aria-label="Load slot 1"]', { timeout: 5000 }).catch(() => {})
  const loaded = page.waitForFunction(() => !document.querySelector('#savesDialog').open, null, { timeout: 10000 })
  expect(await loaded.then(() => true, () => false), 'second visit: the save state is still there and loads')

  // The equivalent of Shift+Reload, which skips the service worker.
  page.loads = 0
  const devtools = await context.newCDPSession(page)
  await devtools.send('Page.reload', { ignoreCache: true }).catch(() => {})
  await page.waitForTimeout(1500)
  expect((await isolated(page)) && page.loads === 2, `forced reload: isolated with ${page.loads - 1} extra load(s)`)

  await page.goto(origin + base)
  await isolated(page)
  page.from = log.length
  await page.setInputFiles('#file', fontProgram)
  await page.waitForFunction(() => ['error', 'exited'].includes(ripple.phase), null, { timeout: 20000 }).catch(() => {})
  const fonts = log.slice(page.from).filter(({ path }) => path.endsWith('.pgf')).map(({ path, status }) => `${path.split('/').pop()} ${status}`)
  expect(fonts.sort().join() === 'jpn0.pgf 200,kr0.pgf 200', `a program with PSP fonts gets both: ${fonts}`)

  await page.goto(`${origin}${base}license.html`)
  expect(await page.getByText('GNU General Public License').isVisible(), 'the license notice opens')
  const text = await page.evaluate(() => fetch('LICENSE.TXT').then((response) => response.text()))
  expect(text.includes('GNU GENERAL PUBLIC LICENSE'), 'the license text is there')
  await page.close()

  page = await open(sibling)
  const state = await page.evaluate(() => ({ controlled: Boolean(navigator.serviceWorker.controller), crossOriginIsolated }))
  expect(!state.controlled && !state.crossOriginIsolated, 'a page next to the folder is left alone')
  await page.close()

  page = await open(broken)
  await page.waitForTimeout(1500)
  const failed = await page.evaluate(() => !crossOriginIsolated && document.querySelector('#error').checkVisibility({ visibilityProperty: true }))
  expect(failed && page.loads === 2, `without working isolation: ${page.loads - 1} extra load(s), then the error shows`)
  await page.close()

  const outside = [...new Set(requests)].filter((url) => /^(https?|wss?):/.test(url) && !url.startsWith(origin + '/'))
  expect(!outside.length, `no requests to other origins ${outside}`)
  const known = [base, broken, sibling]
  const strays = log.filter(({ path, status }) => status >= 400 || !known.some((part) => path.startsWith(part)))
  expect(!strays.length, `no requests outside the folder and no missing files ${strays.map(({ path }) => path)}`)
  expect(!problems.length, `no script errors ${problems}`)
}

async function close({ site, context, profile }) {
  if (context) await Promise.race([context.close(), new Promise((ok) => setTimeout(ok, 5000))]).catch(() => {})
  site?.server.closeAllConnections()
  site?.server.close()
  if (profile) await rm(profile, { recursive: true, force: true, maxRetries: 5 }).catch(() => {})
}

const own = {}
const timer = setTimeout(() => {
  console.error('FAIL: the check took longer than 60 s')
  close(own).finally(() => process.exit(1))
}, 60000)
try {
  const files = await load().catch(() => {
    throw Error('build/site is missing. Run "python3 build.py site" first.')
  })
  checkFiles(files)
  await check(own, files)
} catch (error) {
  expect(false, error.message)
} finally {
  await close(own)
  clearTimeout(timer)
}
console.log(failures.length ? `FAIL: ${failures.length} check(s)` : 'PASS')
process.exit(failures.length ? 1 : 0)
