// Test web/audio.js, the last step of the sound path, without a browser. A pure tone goes in through the
// shared ring in uneven bursts, and what comes out must still be that tone.
import assert from 'node:assert/strict'

const capacity = 8192
let Processor
globalThis.AudioWorkletProcessor = class {
  port = {}
}
globalThis.registerProcessor = (_, processor) => (Processor = processor)

// clock: the emulator's speed relative to the sound hardware. burst: PSP frames delivered at a time.
async function play({ clock = 1, burst = 735, rate = 44100, seconds = 30, stallAt = null, stallMs = 0, pauseAt = null }) {
  globalThis.sampleRate = rate
  await import(`../web/audio.js?rate=${rate}`)
  const buffer = new SharedArrayBuffer(8 + capacity * 4 + 96 + 16)
  const cursors = new Int32Array(buffer, 0, 2)
  const samples = new Int16Array(buffer, 8, capacity * 2)
  const stats = new Int32Array(buffer, 8 + capacity * 4, 24)
  const input = new Int32Array(buffer, 8 + capacity * 4 + 96, 4)
  cursors.fill(-3000) // The cursors must survive wrapping around.
  const sound = new Processor()
  sound.port.onmessage({ data: { buffer, sound: 0, stats: 8 + capacity * 4, input: 8 + capacity * 4 + 96 } })

  let made = 0
  let dropped = 0
  let most = 0
  let backlog = 0
  const output = []
  for (let block = 0; block * 128 < seconds * rate; block++) {
    const now = (block * 128) / rate
    if (pauseAt !== null) Atomics.store(input, 3, Number(now >= pauseAt && now < pauseAt + 1))
    const halted = (stallAt !== null && now >= stallAt && now < stallAt + stallMs / 1000) || input[3]
    if (input[3]) backlog += 128 / rate
    while (!halted && made + burst <= (now - backlog) * 44100 * clock) {
      const queued = (cursors[0] - cursors[1]) >>> 0
      most = Math.max(most, queued)
      if (queued + burst > capacity) dropped += burst
      else {
        for (let i = 0; i < burst; i++) {
          const at = ((cursors[0] + i) & (capacity - 1)) * 2
          samples[at] = Math.round(16000 * Math.sin((made + i) * 0.05))
          samples[at + 1] = -samples[at]
        }
        cursors[0] += burst
      }
      made += burst
    }
    const channels = [new Float32Array(128), new Float32Array(128)]
    assert(sound.process([], [channels]))
    output.push(...channels[0])
    assert(channels[0].every((value, i) => Math.abs(value + channels[1][i]) < 1e-6), 'left and right swapped or shifted')
  }
  // A tone of this pitch cannot jump further than this between samples. A click does.
  const steepest = (0.05 * 44100 * 1.006 * 16000) / 32768 / rate
  let clicks = 0
  for (let i = 1; i < output.length; i++) if (Math.abs(output[i] - output[i - 1]) > steepest) clicks++
  const settled = output.slice(-rate)
  return { gaps: stats[7], repeatedMs: stats[19], clicks, dropped, most, peak: Math.max(...settled.map(Math.abs)) }
}

const cases = {
  'equal clocks': {},
  'emulator 0.1% fast': { clock: 1.001 },
  'emulator 0.1% slow': { clock: 0.999 },
  'two frames at a time': { burst: 1470 },
  '48 kHz output': { rate: 48000 },
}
for (const [name, options] of Object.entries(cases)) {
  const result = await play(options)
  console.log(name.padEnd(26), JSON.stringify(result))
  assert.equal(result.gaps, 0, name)
  assert.equal(result.clicks, 0, name)
  assert.equal(result.dropped, 0, name)
  // Large bursts empty the queue. Repeating once makes enough room.
  assert(result.repeatedMs <= (options.burst ? 20 : 0), name)
  assert(Math.abs(result.peak - 16000 / 32768) < 0.005, name)
}
for (const [stallMs, rate] of [[30, 44100], [50, 44100], [50, 48000], [80, 48000]]) {
  const late = await play({ stallAt: 10, stallMs, rate })
  console.log(`emulator stalls ${stallMs} ms`.padEnd(26), JSON.stringify(late))
  assert.equal(late.gaps, 0, 'hidden')
  assert.equal(late.clicks, 0, 'hidden without a click')
  assert(stallMs < 40 || late.repeatedMs > 0)
}
const stall = await play({ stallAt: 10, stallMs: 300 })
console.log('emulator stalls 300 ms'.padEnd(26), JSON.stringify(stall))
assert.equal(stall.gaps, 1)
const pause = await play({ pauseAt: 10 })
console.log('paused for a second'.padEnd(26), JSON.stringify(pause))
assert.equal(pause.gaps, 0)
assert.equal(pause.repeatedMs, 0)
console.log('PASS')
