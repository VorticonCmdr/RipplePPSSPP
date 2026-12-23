// Plays the emulator's sound ring (host/sound.h) on Chrome's audio thread. It reads shared memory only,
// so neither the page nor the emulator has to be on time for each block.
const pspRate = 44100
const capacity = 8192
const mask = capacity - 1
const target = 1680 // Frames to keep queued, 38 ms. PPSSPP's own default.
const excess = 1200 // Skip ahead when this much more than the target stays queued.
const maxBend = 0.0045 // Largest speed change to follow the emulator's clock. Inaudible.
const low = 320 // With less than this queued, repeat a little instead of running dry.
const blend = 160 // Frames to fade from one place in the sound to another.
const [shortest, longest] = [220, 880] // Of a repetition, 5 to 20 ms.
const length = 384 // Frames to compare to find what fits.
const maxRepeated = 3000 // 68 ms. After that the emulator isn't just late.

class PspSound extends AudioWorkletProcessor {
  constructor() {
    super()
    this.port.onmessage = ({ data }) => {
      this.cursors = new Int32Array(data.buffer, data.sound, 2)
      this.samples = new Int16Array(data.buffer, data.sound + 8, capacity * 2)
      this.stats = new Int32Array(data.buffer, data.stats, 24)
      this.input = new Int32Array(data.buffer, data.input, 4)
      this.playing = false
      this.position = 0 // Fraction of a frame between the read cursor and the next one.
      this.last = [0, 0]
      this.blending = 0
    }
  }

  process(_, [[left, right]]) {
    if (!this.cursors) return true
    if (Atomics.load(this.stats, 16)) {
      // Rewinding. The scraps of sound in between are not worth hearing.
      Atomics.store(this.cursors, 1, Atomics.load(this.cursors, 0))
      this.playing = false
      return this.fade(left, right, 0)
    }
    let read = Atomics.load(this.cursors, 1)
    let queued = (Atomics.load(this.cursors, 0) - read) >>> 0
    if (!this.playing) {
      if (queued < target) return this.fade(left, right, 0)
      // Start with exactly the target: whatever gathered before was never heard.
      read += queued - target
      queued = target
      this.playing = true
      this.volume = 0 // Fade in, since this starts in the middle of a wave.
      this.level = target
      this.lowest = Infinity
      this.window = 0
      this.repeated = 0
      this.blending = 0
    }

    if (queued > low + longest) this.repeated = 0 // More than a repetition can leave, so new sound arrived.
    if (queued < low && !this.blending && !Atomics.load(this.input, 3)) {
      const back = this.repetition(read, queued)
      if (back) {
        read -= back
        queued += back
        this.lowest = 0
        this.repeated += back
        this.offset = back
        this.blending = blend
        Atomics.add(this.stats, 19, Math.round((back * 1000) / pspRate))
      }
    }

    // Emulation delivers sound in bursts, so only a high low-water mark means there is too much.
    this.lowest = Math.min(this.lowest, queued)
    this.window += left.length
    if (this.window >= sampleRate / 4) {
      if (this.lowest > target + excess) {
        const skip = this.lowest - target
        read += skip
        queued -= skip
        this.offset = -skip
        this.blending = blend
        this.level = queued
      }
      this.lowest = Infinity
      this.window = 0
    }
    this.level += (queued - this.level) / 128
    const bend = Math.max(-maxBend, Math.min(maxBend, (this.level - target) / 100000))
    const step = (pspRate / sampleRate) * (1 + bend)

    let peak = 0
    let i = 0
    for (; i < left.length && queued >= 2; i++) {
      const a = (read & mask) * 2
      const b = ((read + 1) & mask) * 2
      const scale = this.volume / 32768
      left[i] = (this.samples[a] + (this.samples[b] - this.samples[a]) * this.position) * scale
      right[i] = (this.samples[a + 1] + (this.samples[b + 1] - this.samples[a + 1]) * this.position) * scale
      if (this.blending > 0) {
        const c = ((read + this.offset) & mask) * 2
        const d = ((read + this.offset + 1) & mask) * 2
        const old = this.blending / blend
        left[i] += ((this.samples[c] + (this.samples[d] - this.samples[c]) * this.position) * scale - left[i]) * old
        right[i] += ((this.samples[c + 1] + (this.samples[d + 1] - this.samples[c + 1]) * this.position) * scale - right[i]) * old
      }
      if (this.volume < 1) this.volume = Math.min(1, this.volume + 1 / 256)
      peak = Math.max(peak, Math.abs(left[i]), Math.abs(right[i]))
      this.position += step
      const whole = Math.floor(this.position)
      this.position -= whole
      read += whole
      queued -= whole
      if (this.blending > 0) this.blending = Math.max(0, this.blending - whole)
    }
    Atomics.store(this.cursors, 1, read)
    if (peak * 32768 > Atomics.load(this.stats, 8)) Atomics.store(this.stats, 8, Math.round(peak * 32768))
    if (i) this.last = [left[i - 1], right[i - 1]]
    if (i < left.length) {
      // Ran dry. Refill to the target first, or every block would crackle.
      this.playing = false
      if (!Atomics.load(this.input, 3) && !Atomics.load(this.stats, 16)) Atomics.add(this.stats, 7, 1)
      this.fade(left, right, i)
    }
    return true
  }

  // The emulator is late. Returns how many frames to go back so that what was just heard fits best with what came
  // before the new place, or 0 if that isn't possible.
  repetition(read, queued) {
    if (queued < blend + 2 || this.repeated > maxRepeated || read >>> 0 < length + longest) return 0
    const at = (frame) => this.samples[(frame & mask) * 2] + this.samples[(frame & mask) * 2 + 1] / 2
    let best = 0
    let bestScore = -Infinity
    for (let back = shortest; back <= longest; back += 2) {
      let product = 0
      let energy = 1
      for (let i = 2; i <= length; i += 3) {
        const other = at(read - back - i)
        product += at(read - i) * other
        energy += other * other
      }
      const score = product / Math.sqrt(energy)
      if (score > bestScore) [best, bestScore] = [back, score]
    }
    return best
  }

  // Let the last value die away instead of cutting it off, which would click.
  fade(left, right, from) {
    for (let i = from; i < left.length; i++) {
      left[i] = this.last[0] *= 0.98
      right[i] = this.last[1] *= 0.98
    }
    return true
  }
}
registerProcessor('psp-sound', PspSound)
