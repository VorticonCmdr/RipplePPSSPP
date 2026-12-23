// Replay scenes twice and compare hashes of the CPU, the memory and the sound along the way.
//   node lab/replay.mjs [--list file.json] [--every seconds] [--a dir] [--b dir] [--cpu-a ir|jit]
//                       [--cpu-b jit|ir] [scene ...]
// By default both runs use build/web, one with the IR interpreter and one with the JIT, so this checks at once
// that the emulator repeats itself and that the JIT is right. With --a and --b it compares two builds. Reports the first moment where the runs part.
import { parseArgs } from 'node:util'
import { resolve } from 'node:path'
import { serve } from '../web/serve.js'
import { defaultLists, launch, readScenes, runScene } from './run.mjs'

const current = resolve(import.meta.dirname, '../build/web')
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    list: { type: 'string', multiple: true },
    every: { type: 'string', default: '1' },
    a: { type: 'string', default: current },
    b: { type: 'string', default: current },
    'cpu-a': { type: 'string', default: 'ir' },
    'cpu-b': { type: 'string', default: 'jit' },
  },
})
const every = Number(values.every)
const scenes = await readScenes(values.list ?? defaultLists(), positionals)
const parts = ['time', 'cpu', 'memory', 'video memory', 'sound']

const { server, url } = await serve({ builds: { a: resolve(values.a), b: resolve(values.b) } })
const browser = await launch()
let failed = 0
try {
  // One scene at a time, but both runs of it together: they don't need a quiet machine.
  for (const scene of scenes) {
    const times = Array.from({ length: Math.floor(scene.to / every) }, (_, i) => (i + 1) * every)
    const run = async (name, cpu) =>
      (await runScene(browser, `${url}${name}/`, scene, { cpu, lab: { hashes: times.join() }, finished: times.length }))
        .map(({ text }) => text.split(' '))
    const begin = performance.now()
    const [a, b] = await Promise.all([run('a', values['cpu-a']), run('b', values['cpu-b'])])
    const seconds = ((performance.now() - begin) / 1000).toFixed(0)
    const at = a.findIndex((hash, i) => hash.join() !== b[i].join())
    if (at < 0) console.log(`ok    ${scene.name}: ${times.length} equal hashes over ${scene.to} s (${seconds} s)`)
    else {
      failed++
      const different = parts.filter((_, i) => a[at][i + 1] !== b[at][i + 1])
      console.log(`FAIL  ${scene.name}: different from ${times[at]} s on: ${different.join(', ')}`)
      console.log(`      a ${a[at].slice(1).join(' ')}\n      b ${b[at].slice(1).join(' ')}`)
    }
  }
} catch (error) {
  failed++
  console.log(`FAIL  ${error.message}`)
} finally {
  await browser.close()
  server.close()
}
console.log(failed ? 'FAIL' : 'PASS')
process.exit(failed ? 1 : 0)
