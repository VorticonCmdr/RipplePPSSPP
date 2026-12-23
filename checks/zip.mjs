// Test web/zip.js against the system's zip tools, and the rules for where imported files go.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { placeOnStick } from '../web/backup.js'
import { crc32, makeZip, readZip } from '../web/zip.js'

const text = new TextEncoder()
assert.equal(crc32(text.encode('123456789')), 0xcbf43926)

const folder = mkdtempSync(join(tmpdir(), 'ripple-zip-'))
try {
  const time = new Date(2026, 5, 7, 8, 9, 10).getTime()
  const noise = Uint8Array.from({ length: 200000 }, (_, i) => (i * i * 31) >> 5)
  const entries = [
    { path: 'PSP/SAVEDATA/ÜBUNG/DATA.BIN', bytes: noise, time },
    { path: 'PSP/SAVEDATA/ÜBUNG/EMPTY', bytes: new Uint8Array(0), time },
  ]
  const ours = makeZip(entries)
  for (const [i, entry] of (await readZip(ours)).entries()) {
    assert.equal(entry.path, entries[i].path)
    assert.deepEqual(await entry.read(), entries[i].bytes)
  }
  const file = join(folder, 'ours.zip')
  writeFileSync(file, Buffer.from(await ours.arrayBuffer()))
  // Python reads names and times strictly.
  const listing = execFileSync('python3', ['-c', `
import sys, zipfile
z = zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None
for i in z.infolist(): print(i.filename, i.file_size, *i.date_time)`, file], { encoding: 'utf8', env: { ...process.env, PYTHONIOENCODING: 'utf8' } })
  assert.equal(listing, 'PSP/SAVEDATA/ÜBUNG/DATA.BIN 200000 2026 6 7 8 9 10\nPSP/SAVEDATA/ÜBUNG/EMPTY 0 2026 6 7 8 9 10\n')

  mkdirSync(join(folder, 'in/SAVE1'), { recursive: true })
  writeFileSync(join(folder, 'in/SAVE1/PARAM.SFO'), 'sfo '.repeat(5000))
  execFileSync('zip', ['-qr9', '../theirs.zip', '.'], { cwd: join(folder, 'in') })
  const bytes = readFileSync(join(folder, 'theirs.zip'))
  const [theirs] = await readZip(new Blob([bytes]))
  assert.equal(theirs.path, 'SAVE1/PARAM.SFO')
  assert.equal(new TextDecoder().decode(await theirs.read()), 'sfo '.repeat(5000))

  // Any damage must be noticed, never imported.
  const broken = Buffer.from(bytes)
  broken[broken.indexOf('PARAM.SFO') + 'PARAM.SFO'.length + 30] ^= 0xff
  await assert.rejects(async () => (await readZip(new Blob([broken])))[0].read(), /damaged/)
  await assert.rejects(readZip(new Blob([bytes.subarray(0, 60)])), /not a ZIP/)
  await assert.rejects(readZip(new Blob(['hello'])), /not a ZIP/)
} finally {
  rmSync(folder, { recursive: true })
}

const folders = new Set(['ULUS1', 'backup/ULUS1'])
for (const [from, to] of Object.entries({
  'PSP/SAVEDATA/ULUS1/DATA.BIN': 'PSP/SAVEDATA/ULUS1/DATA.BIN',
  'my stick/PSP/SAVEDATA/ULUS1/DATA.BIN': 'PSP/SAVEDATA/ULUS1/DATA.BIN',
  'SAVEDATA/ULUS1/DATA.BIN': 'PSP/SAVEDATA/ULUS1/DATA.BIN',
  'PSP/PPSSPP_STATE/ULUS1_1.00_0.ppst': 'PSP/PPSSPP_STATE/ULUS1_1.00_0.ppst',
  'ULUS1/DATA.BIN': 'PSP/SAVEDATA/ULUS1/DATA.BIN',
  'backup/ULUS1/DATA.BIN': 'PSP/SAVEDATA/ULUS1/DATA.BIN',
  'PSP/SYSTEM/ppsspp.ini': null,
  'OTHER/readme.txt': null,
  'PSP/SAVEDATA/../../evil': null,
  '__MACOSX/PSP/SAVEDATA/ULUS1/DATA.BIN': null,
  'PSP/SAVEDATA/ULUS1/.DS_Store': null,
}))
  assert.equal(placeOnStick(from, folders), to, from)
console.log('PASS')
