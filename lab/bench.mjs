// Compare the speed of two builds in Chrome, without a speed limit.
//   node lab/bench.mjs --a dir [--b dir] [--pairs 6] [--cpu-a jit|ir] [--cpu-b jit|ir] [--slowdown-b microseconds]
//                      [--scale-a 1] [--scale-b 4]
//                      [--list file.json] [--json file] [scene ...]
// Without --a, both sides are build/web: with --slowdown-b that shows what the benchmark can notice, and
// without it, whether it raises false alarms.
//
// Runs alternate (AB, BA, AB, ...) and are compared pair by pair, so other programs on the computer disturb
// both sides alike. A scene counts as slower or faster only if the median differs by at least 2% and
// the whole 95% interval agrees on the direction.
import { writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { serve } from '../web/serve.js'
import { defaultLists, launch, readScenes, runScene } from './run.mjs'
import { compare } from './statistics.mjs'

const current = resolve(import.meta.dirname, '../build/web')
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    a: { type: 'string', default: current },
    b: { type: 'string', default: current },
    'cpu-a': { type: 'string', default: 'jit' },
    'cpu-b': { type: 'string', default: 'jit' },
    'scale-a': { type: 'string', default: '1' }, // Picture resolution, 1 to 4
    'scale-b': { type: 'string', default: '1' },
    'slowdown-b': { type: 'string', default: '0' },
    pairs: { type: 'string', default: '6' },
    list: { type: 'string', multiple: true },
    json: { type: 'string' },
  },
})
const pairs = Number(values.pairs)
if (!Number.isInteger(pairs) || pairs < 6) throw Error('A 95% interval needs at least 6 pairs')
const scenes = (await readScenes(values.list ?? defaultLists(), positionals)).filter(({ bench }) => bench)
if (!scenes.length) throw Error('None of these scenes has a part to benchmark')
const sides = {
  a: { cpu: values['cpu-a'], scale: Number(values['scale-a']), slowdown: 0 },
  b: { cpu: values['cpu-b'], scale: Number(values['scale-b']), slowdown: Number(values['slowdown-b']) },
}

const { server, url } = await serve({ builds: { a: resolve(values.a), b: resolve(values.b) } })
const browser = await launch()
const results = []
try {
  for (const scene of scenes) {
    const [from, to] = scene.bench
    // Real milliseconds per emulated second.
    const measure = async (name) => {
      const { cpu, scale, slowdown } = sides[name]
      const marks = await runScene(browser, `${url}${name}/`, scene, {
        cpu, scale, lab: { marks: `${from},${to}`, ...(slowdown && { slowdown }) }, finished: 2,
      })
      return (marks[1].ms - marks[0].ms) / (to - from)
    }
    // Not counted: the first runs fill caches.
    await measure('a')
    await measure('b')
    const a = [], b = []
    for (let i = 0; i < pairs; i++) {
      for (const name of i % 2 ? ['b', 'a'] : ['a', 'b']) (name === 'a' ? a : b).push(await measure(name))
    }
    const result = { scene: scene.name, ...compare(a, b), a, b }
    results.push(result)
    const percent = (ratio) => `${ratio >= 1 ? '+' : ''}${((ratio - 1) * 100).toFixed(1)}%`
    console.log(
      `${scene.name.padEnd(16)} A ${result.medianA.toFixed(1).padStart(7)}  B ${result.medianB.toFixed(1).padStart(7)} ms per emulated second` +
        `   B takes ${percent(result.ratio)} (${percent(result.low)} to ${percent(result.high)})  ${result.verdict}`,
    )
  }
} finally {
  await browser.close()
  server.close()
}
if (values.json) await writeFile(values.json, JSON.stringify({ date: new Date().toISOString(), pairs, sides, results }, null, 1))
const slower = results.filter(({ verdict }) => verdict === 'slower')
console.log(slower.length ? `SLOWER: ${slower.map(({ scene }) => scene).join(', ')}` : 'No scene got slower')
process.exit(slower.length ? 1 : 0)
