// Record what a game sends to the graphics chip for single frames, and compare how native PPSSPP and Chrome
// draw them. A dump needs no game to play back, so it is a quick test of the graphics alone.
//   node lab/dumps.mjs [--list file.json] [scene ...]
// Scenes give the moments as "dumps", in emulated seconds. Dumps contain the game's own graphics, so they stay
// in ignored folders: build/dumps.
import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs, promisify } from 'node:util'
import { defaultLists, readScenes } from './run.mjs'

const root = resolve(import.meta.dirname, '..')
const { values, positionals } = parseArgs({ allowPositionals: true, options: { list: { type: 'string', multiple: true } } })
const scenes = (await readScenes(values.list ?? defaultLists(), positionals)).filter(({ dumps }) => dumps)
if (!scenes.length) throw Error('None of these scenes has moments to dump')
const folder = join(root, 'build/dumps')
await mkdir(folder, { recursive: true })
const temporary = await mkdtemp(join(tmpdir(), 'ripple-dumps-'))
const run = promisify(execFile)

const record = async ({ name, file, dumps, presses }) => {
  const paths = dumps.map((time) => join(folder, `${name}-${time}.ppdmp`))
  await Promise.all(paths.map((path) => rm(path, { force: true })))
  await run(join(root, 'build/native-gl/PPSSPPHeadless'), [
    '--graphics=opengl', '--cpu=ir', `--memstick=${join(temporary, name)}`, ...(presses ? [`--press=${presses}`] : []),
    `--record-dump-at=${dumps.map((time, i) => `${time}:${paths[i]}`)}`,
    `--timeout-emulated=${dumps.at(-1) + 1}`, '--timeout-wall=150', file,
  ]).catch(() => {}) // A program stopped by a time limit counts as an error.
  const missing = paths.filter((path) => !existsSync(path))
  if (missing.length) throw Error(`Not recorded: ${missing.join(', ')}`)
  return paths
}
let code = 1
try {
  const paths = (await Promise.all(scenes.map(record))).flat()
  const child = spawn(process.execPath, [join(root, 'checks/pictures.mjs'), ...paths], { stdio: 'inherit' })
  code = await new Promise((done) => child.on('exit', (exit) => done(exit ?? 1)))
} finally {
  await rm(temporary, { recursive: true, force: true })
}
process.exit(code)
