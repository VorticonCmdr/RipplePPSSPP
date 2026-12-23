// Export and import of the Memory Stick as a ZIP file, with the folders a PSP or PPSSPP uses.
import { claim, openRoot, walk, writeFile } from './memstick.js'
import { makeZip, readZip } from './zip.js'

const limit = 512 * 1024 * 1024

export async function readStick() {
  const files = []
  for await (const { path, handle } of walk(await openRoot()))
    if (handle.kind === 'file') files.push({ path, file: await handle.getFile() })
  return files
}

export async function exportStick() {
  const entries = []
  for (const { path, file } of await readStick())
    entries.push({ path, bytes: new Uint8Array(await file.arrayBuffer()), time: file.lastModified })
  if (!entries.length) throw Error('There are no saves to export yet.')
  return makeZip(entries)
}

// Where a file from a ZIP belongs on the stick, or null if it is not a save. Backups may start above PSP,
// at SAVEDATA, or with the folder of a single save.
export function placeOnStick(path, saveFolders) {
  const parts = path.split('/').filter((part) => part && part !== '.')
  if (parts.includes('..') || parts.includes('__MACOSX') || parts.at(-1).startsWith('.')) return null
  for (const folder of ['SAVEDATA', 'PPSSPP_STATE']) {
    const at = parts.indexOf(folder)
    if (at >= 0 && parts.length > at + 1) return ['PSP', ...parts.slice(at)].join('/')
  }
  // The folder of a single save, known by its PARAM.SFO.
  if (parts.length >= 2 && saveFolders.has(parts.slice(0, -1).join('/')))
    return ['PSP', 'SAVEDATA', ...parts.slice(-2)].join('/')
  return null
}

// Reads and checks everything before anything is written.
export async function readBackup(zip) {
  const entries = await readZip(zip)
  const saveFolders = new Set(
    entries
      .filter(({ path }) => /\/PARAM\.SFO$/i.test(path))
      .map(({ path }) => path.split('/').filter((part) => part && part !== '.').slice(0, -1).join('/')),
  )
  const files = new Map()
  let total = 0
  for (const entry of entries) {
    const path = placeOnStick(entry.path, saveFolders)
    if (!path) continue
    total += entry.size
    if (total > limit) throw Error('This backup is larger than 512 MB.')
    files.set(path, await entry.read())
  }
  if (!files.size) throw Error('No PSP saves were found in this ZIP file.')
  const present = new Set((await readStick()).map(({ path }) => path))
  return { files, replaced: [...files.keys()].filter((path) => present.has(path)).length }
}

export async function writeBackup({ files }) {
  const release = await claim()
  try {
    const root = await openRoot()
    for (const [path, bytes] of files) await writeFile(root, path, bytes)
  } finally {
    release()
  }
}
