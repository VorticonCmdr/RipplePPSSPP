// Test what web/check.js says about good and bad files.
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { checkFile } from '../web/check.js'

const disc = (system, sectors, size) => {
  const bytes = Buffer.alloc(size)
  bytes.write('\x01CD001', 0x8000, 'latin1')
  bytes.write(system.padEnd(32), 0x8008)
  bytes.writeUInt32LE(sectors, 0x8050)
  return new Blob([bytes])
}
assert.equal(await checkFile(disc('PSP GAME', 1024, 2 << 20)), '')
assert.match(await checkFile(disc('PSP GAME', 2048, 2 << 20)), /has 2 MB of 4 MB/)
await assert.rejects(checkFile(disc('PLAYSTATION', 1024, 2 << 20)), /another PlayStation/)
assert.equal(await checkFile(disc('Win32', 1024, 2 << 20)), '')
await assert.rejects(checkFile(new Blob([])), /empty/)
await assert.rejects(checkFile(new Blob(['hello'])), /not a PSP game/)
await assert.rejects(checkFile(new Blob(['PK\x03\x04 more'])), /ZIP/)
await assert.rejects(checkFile({ size: 1, slice: () => ({ arrayBuffer: async () => { throw Error('gone') } }) }), /cannot be read/)

const demos = resolve(import.meta.dirname, '../vendor/ppsspp/pspautotests/demos')
let count = 0
for (const name of readdirSync(demos).filter((name) => /\.(pbp|prx|elf|iso|cso)$/i.test(name))) {
  assert.equal(await checkFile(new Blob([readFileSync(join(demos, name))])), '', name)
  count++
}
const cube = readFileSync(join(demos, 'cube.pbp'))
const cut = cube.subarray(0, cube.readUInt32LE(32))
assert.match(await checkFile(new Blob([cut.subarray(0, 60)])), /incomplete/)
assert(count > 10)
console.log(`PASS (${count} demos)`)
