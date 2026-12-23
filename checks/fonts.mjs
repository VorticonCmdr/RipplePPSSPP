// Check that the two large PSP fonts are fetched when a program first uses the font library, and only then.
//   node checks/fonts.mjs [--old dir] [program that needs no fonts]
// --old: an earlier browser build to compare the CPU, the memory and the sound with. The program is the cube demo by default.
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { launch } from '../lab/run.mjs'
import { serve } from '../web/serve.js'

const root = resolve(import.meta.dirname, '..')
const { values, positionals } = parseArgs({ allowPositionals: true, options: { old: { type: 'string' } } })
const tests = resolve(root, 'vendor/ppsspp/pspautotests')
const withFonts = resolve(tests, 'tests/font/glyphs.prx')
const without = resolve(positionals[0] ?? resolve(tests, 'demos/cube.pbp'))

const { server, url } = await serve({ builds: values.old ? { old: resolve(values.old) } : {} })
const browser = await launch()
let failed = 0
const check = (ok, text) => {
  if (!ok) failed++
  console.log(`${ok ? 'ok   ' : 'FAIL '} ${text}`)
}

// answer: what to do with a request for a font.
async function run(file, { path = '', answer } = {}) {
  const context = await browser.newContext()
  try {
    const page = await context.newPage()
    const fonts = []
    await context.route(/\.pgf$/, async (route) => {
      fonts.push(route.request().url().split('/').pop())
      await (answer ? answer(route, page) : route.continue())
    })
    await page.addInitScript(() => {
      window.rippleOptions = { cpu: 'jit', unthrottled: true, lab: { clock: 1700000000, events: '0:0:0:0', hashes: '0.5,1,2' } }
    })
    await page.goto(url + path)
    await page.setInputFiles('#file', file)
    await page.waitForFunction(() => ripple.labLog.length >= 3 || ripple.phase === 'error', null, { timeout: 60000, polling: 50 })
    const result = await page.evaluate(() => ({
      phase: ripple.phase, hashes: ripple.labLog.map(({ text }) => text).join('\n'),
      error: document.querySelector('#error').hidden ? '' : document.querySelector('#error').textContent.trim(),
      status: document.querySelector('#status').textContent,
    }))
    return { fonts: fonts.sort().join(), ...result }
  } finally {
    await context.close()
  }
}

try {
  const plain = await run(without)
  check(plain.phase !== 'error' && plain.fonts === '', `a program without PSP fonts fetches none${plain.fonts && `, but got ${plain.fonts}`}`)

  let notice = ''
  const slow = await run(withFonts, {
    answer: async (route, page) => {
      await page.waitForTimeout(500)
      notice ||= await page.evaluate(() => document.querySelector('#status').textContent)
      await route.continue()
    },
  })
  check(slow.phase !== 'error' && slow.fonts === 'jpn0.pgf,kr0.pgf', `a program with PSP fonts fetches each once: ${slow.fonts}`)
  check(/Downloading a PSP font/.test(notice), `the page says so meanwhile: ${notice}`)
  check(!/Downloading/.test(slow.status), `and no longer afterwards: ${slow.status}`)
  if (values.old) {
    const old = await run(withFonts, { path: 'old/' })
    check(old.hashes === slow.hashes, 'the CPU, the memory and the sound are the same as in the earlier build')
  }

  const offline = await run(withFonts, { answer: (route) => route.abort() })
  check(offline.phase !== 'error' && offline.hashes, 'without a connection, the program still runs')
  check(/font could not be downloaded/.test(offline.error), `and the page explains it: ${offline.error}`)
  check(offline.hashes !== slow.hashes, 'the test program notices missing fonts, so it is a real test')
} catch (error) {
  check(false, error.message)
} finally {
  await browser.close()
  server.close()
}
console.log(failed ? 'FAIL' : 'PASS')
process.exit(failed ? 1 : 0)
