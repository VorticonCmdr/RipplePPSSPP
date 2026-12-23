// Test web/disc.js: every read must return the file's own bytes, and memory must stay bounded.
import assert from 'node:assert/strict'
import { Disc } from '../web/disc.js'

const size = 45 * (1 << 20) + 12345
const byte = (at) => (at * 31 + (at >>> 8) * 7 + (at >>> 16) * 13) & 255
const bytes = Uint8Array.from({ length: size }, (_, at) => byte(at))
const make = () => new Disc(size, (a, b) => bytes.slice(a, b), async (a, b) => bytes.slice(a, b))

let seed = 1
const random = (limit) => (seed = (seed * 48271) % 2147483647) % limit
const disc = make()
const target = new Uint8Array(4 << 20)
for (let i = 0; i < 3000; i++) {
  const position = random(size + 5000)
  const length = random(10) ? random(5000) : random(3 << 20)
  const offset = random(1000)
  target.fill(99, 0, offset + length + 8)
  const count = disc.read(target, offset, length, position)
  assert.equal(count, Math.max(0, Math.min(length, size - position)))
  assert.deepEqual(target.subarray(offset, offset + count), bytes.subarray(position, position + count))
  assert(target.subarray(0, offset).every((value) => value === 99) && target[offset + count] === 99, 'wrote outside the target')
  assert(disc.pieces.size <= 32)
  if (i % 7 === 0) await null // Let prepared pieces arrive between reads.
}

const onward = make()
for (let at = 0; at < size; at += 2048) {
  onward.read(target, 0, 2048, at)
  if (at % (1 << 18) === 0) await new Promise(setImmediate)
}
assert.equal(onward.waits, 1, 'reading onwards must only wait for the first piece')

const broken = new Disc(size, () => { throw Error('gone') }, async () => { throw Error('gone') })
assert.throws(() => broken.read(target, 0, 10, 0), /gone/)
console.log('PASS')
