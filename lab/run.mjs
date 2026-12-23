// Runs one scene in Chrome from power-on, exactly and without a speed limit.
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { chromium } from 'playwright-core'
import { clock, eventsFromPresses } from './input.mjs'

const root = resolve(import.meta.dirname, '..')

// A scene has a name, a file, and optionally `to`, its end in emulated seconds, presses or a
// replay recorded by the player with ?record, and `bench`, the part to benchmark: about a
// real second, or the measurement is mostly noise. Paths are relative to the list.
export async function readScenes(lists, names = []) {
  const scenes = []
  for (const list of lists) {
    const folder = dirname(resolve(list))
    for (const scene of JSON.parse(await readFile(list, 'utf8'))) {
      const file = resolve(folder, scene.file)
      if (!existsSync(file)) throw Error(`${scene.name}: ${file} is missing`)
      const replay = scene.replay && JSON.parse(await readFile(resolve(folder, scene.replay), 'utf8'))
      const to = scene.to ?? (replay ? Math.floor(replay.seconds) : 6)
      scenes.push({
        to, ...scene, file,
        lab: {
          clock: replay?.clock ?? clock,
          // Without any events the host would take the page's input and other time steps.
          events: replay ? replay.events : eventsFromPresses(scene.presses ?? '') || '0:0:0:0',
        },
      })
    }
  }
  const unknown = names.filter((name) => !scenes.some((scene) => scene.name === name))
  if (unknown.length) throw Error(`Unknown scene: ${unknown.join(', ')}. There are ${scenes.map(({ name }) => name).join(', ')}.`)
  return names.length ? scenes.filter(({ name }) => names.includes(name)) : scenes
}

export const defaultLists = () =>
  [resolve(root, 'lab/scenes.json'), resolve(root, 'private/scenes.json')].filter((list) => existsSync(list))

export const launch = (args = []) =>
  chromium.launch({
    channel: 'chrome',
    args: [...args, '--autoplay-policy=no-user-gesture-required', ...(process.platform === 'darwin' ? ['--use-angle=metal'] : [])],
  })

// lab: more settings from host/lab.h. finished: how many hashes and marks to wait for. atMark is called
// when a mark arrives.
export async function runScene(browser, url, scene, { lab = {}, cpu = 'jit', scale = 1, finished, atMark, timeout = 180000 }) {
  const context = await browser.newContext()
  try {
    const page = await context.newPage()
    await page.addInitScript((options) => (window.rippleOptions = options), {
      cpu, scale, unthrottled: true, lab: { ...scene.lab, ...lab },
    })
    await page.goto(url)
    await page.setInputFiles('#file', scene.file)
    if (atMark) {
      const seen = async (count) => {
        await page.waitForFunction((count) => ripple.labLog.length >= count, count, { timeout, polling: 20 })
        await atMark()
      }
      for (let count = 1; count <= finished; count++) await seen(count)
    }
    const wait = page.waitForFunction(
      (count) => ripple.labLog.length >= count || ripple.errors.length || ripple.phase === 'exited', finished, { timeout, polling: 100 })
    await wait
    const { log, errors, jit } = await page.evaluate(() => ({ log: ripple.labLog, errors: ripple.errors, jit: ripple.jitReport }))
    log.jit = jit
    if (log.length < finished) throw Error(`${scene.name}: ${errors.join('; ') || 'the program ended early'}`)
    return log
  } finally {
    await context.close()
  }
}
