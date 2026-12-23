// Where does the time go? Samples every thread of the emulator during the part of a scene that a benchmark
// measures, and lists the functions with the most time of their own.
//   node lab/profile.mjs [--build dir] [--cpu jit] [--top 30] [--seconds from-to] scene
// Function names need the build that lab/names.sh makes: --build build/web-names
import { createServer } from 'node:net'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { serve } from '../web/serve.js'
import { defaultLists, launch, readScenes, runScene } from './run.mjs'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    build: { type: 'string', default: resolve(import.meta.dirname, '../build/web') },
    cpu: { type: 'string', default: 'jit' },
    top: { type: 'string', default: '30' },
    list: { type: 'string', multiple: true },
    seconds: { type: 'string' },
  },
})
const [scene] = (await readScenes(values.list ?? defaultLists(), positionals)).filter(({ bench }) => bench)
if (!scene) throw Error('This scene has no part to benchmark')

const { server, url } = await serve({ builds: { a: resolve(values.build) } })
const port = await new Promise((done) => {
  const probe = createServer().listen(0, '127.0.0.1', () => {
    const { port } = probe.address()
    probe.close(() => done(port))
  })
})
const browser = await launch([`--remote-debugging-port=${port}`])
try {
  const { webSocketDebuggerUrl } = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()
  // A second connection of our own, because Playwright does not hand out the workers inside workers.
  const socket = new WebSocket(webSocketDebuggerUrl)
  await new Promise((done) => (socket.onopen = done))
  const waiting = new Map()
  const sessions = new Map()
  let last = 0
  const send = (method, params = {}, sessionId) =>
    new Promise((done) => {
      waiting.set(++last, done)
      socket.send(JSON.stringify({ id: last, method, params, sessionId }))
    })
  const follow = (sessionId) =>
    send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, sessionId)
  socket.onmessage = ({ data }) => {
    const { id, method, params, result } = JSON.parse(data)
    if (id) return waiting.get(id)?.(result)
    if (method === 'Target.attachedToTarget') {
      sessions.set(params.sessionId, params.targetInfo)
      follow(params.sessionId)
    }
  }
  await follow()

  const [from, to] = values.seconds?.split('-').map(Number) ?? scene.bench
  let begun
  const profiles = []
  const { jit } = await runScene(browser, `${url}a/`, scene, {
    cpu: values.cpu, lab: { marks: `${from},${to}` }, finished: 2,
    atMark: () => {
      const workers = [...sessions].filter(([, { type }]) => type === 'worker').map(([id]) => id)
      if (!begun) {
        begun = Promise.all(workers.map(async (id) => {
          await send('Profiler.enable', {}, id)
          await send('Profiler.setSamplingInterval', { interval: 200 }, id)
          await send('Profiler.start', {}, id)
        }))
        return begun
      }
      return begun.then(async () => {
        for (const id of workers) profiles.push((await send('Profiler.stop', {}, id))?.profile)
      })
    },
  })

  console.log(jit)
  for (const profile of profiles.filter(Boolean)) {
    const own = new Map()
    const nodes = new Map(profile.nodes.map((node) => [node.id, node.callFrame]))
    let all = 0
    profile.samples.forEach((id, i) => {
      const { functionName, url } = nodes.get(id)
      const name = /^wasm-function/.test(functionName) && !url.includes('rippleppsspp') ? '(JIT code)' : functionName || '(anonymous)'
      const time = profile.timeDeltas[i] / 1000
      all += time
      own.set(name, (own.get(name) ?? 0) + time)
    })
    const idle = (own.get('(idle)') ?? 0) + (own.get('(program)') ?? 0)
    const waiting = idle + (own.get('_do_futex_wait') ?? 0)
    if (all - waiting < 50) continue
    console.log(`\n--- a thread, ${(all - waiting).toFixed(0)} of ${all.toFixed(0)} ms busy, ${((all - waiting) / (to - from)).toFixed(1)} ms per emulated second`)
    for (const [name, time] of [...own].sort((a, b) => b[1] - a[1]).slice(0, Number(values.top)))
      console.log(`${((time / all) * 100).toFixed(1).padStart(6)}%  ${(time / (to - from)).toFixed(2).padStart(7)} ms/s  ${name.slice(0, 130)}`)
  }
  socket.close()
} finally {
  await browser.close()
  server.close()
}
