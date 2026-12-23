// The Memory Stick. The emulator works on files in memory. This keeps a copy of them in the browser's
// private storage (OPFS), so that saves survive a reload.
//
// Other projects may share this origin, hence the folder and lock names.
const folder = 'rippleppsspp'
const lock = 'rippleppsspp-memory-stick'
// PPSSPP's own settings and caches are not part of the player's saves.
const skipped = [/^PSP\/SYSTEM(\/|$)/, /^PSP\/NAND(\/|$)/, /\.tmp$/]
const skip = (path) => skipped.some((pattern) => pattern.test(path))

// Resolves once this tab alone uses the stick. The returned function gives it back; closing the tab does too.
export async function claim(waitMs = 3000) {
  return new Promise((resolve, reject) => {
    navigator.locks
      .request(lock, { signal: AbortSignal.timeout(waitMs) }, () => new Promise((release) => resolve(release)))
      .catch((error) =>
        reject(
          ['AbortError', 'TimeoutError'].includes(error.name)
            ? Error('Your saves are in use in another tab. Close that tab, reload this page and try again.')
            : error,
        ),
      )
  })
}

export async function openRoot() {
  const root = await navigator.storage.getDirectory()
  const own = await root.getDirectoryHandle(folder, { create: true })
  return own.getDirectoryHandle('memstick', { create: true })
}

async function enter(root, parts, create) {
  let directory = root
  for (const part of parts) directory = await directory.getDirectoryHandle(part, { create })
  return directory
}

// Every folder and file below `directory`, folders before what is in them.
export async function* walk(directory, prefix = '') {
  for await (const [name, handle] of directory.entries()) {
    const path = prefix + name
    if (skip(path)) continue
    yield { path, handle }
    if (handle.kind === 'directory') yield* walk(handle, path + '/')
  }
}

// Chrome writes into a temporary file and swaps it in on close, so a file is never left half written.
export async function writeFile(root, path, bytes) {
  const parts = path.split('/')
  const name = parts.pop()
  const directory = await enter(root, parts, true)
  const writable = await (await directory.getFileHandle(name, { create: true })).createWritable()
  try {
    await writable.write(bytes)
  } catch (error) {
    await writable.abort().catch(() => {})
    throw error
  }
  await writable.close()
}

async function remove(root, path) {
  const parts = path.split('/')
  const name = parts.pop()
  try {
    await (await enter(root, parts, false)).removeEntry(name, { recursive: true })
  } catch (error) {
    if (error.name !== 'NotFoundError') throw error
  }
}

export class MemoryStick {
  // report(state, error) gets 'saving', 'saved' or 'failed'.
  constructor(core, base, root, report) {
    Object.assign(this, { core, base, root, report })
    this.stored = new Map() // Path in storage to the { node, version } it holds. A new file under an old name has another node.
    this.running = null
    this.changed = false
    this.timer = null
  }

  async load() {
    const { FS } = this.core
    for await (const { path, handle } of walk(this.root)) {
      const target = `${this.base}/${path}`
      if (handle.kind === 'directory') FS.mkdirTree(target)
      else {
        const file = await handle.getFile()
        FS.writeFile(target, new Uint8Array(await file.arrayBuffer()))
        FS.utime(target, file.lastModified, file.lastModified)
      }
      this.stored.set(path, { node: FS.lookupPath(target).node, version: 0 })
    }
    this.watch()
  }

  // Emscripten has no events for changed files, so listen to the operations that change them.
  watch() {
    const { file, dir } = this.core.MEMFS.ops_table
    const wrap = (table, name, touched) => {
      const original = table[name]
      table[name] = (...args) => {
        const result = original(...args)
        const node = touched(...args)
        if (this.inside(node)) {
          node.version = (node.version ?? 0) + 1
          this.schedule()
        }
        return result
      }
    }
    wrap(file.stream, 'write', (stream) => stream.node)
    wrap(file.node, 'setattr', (node) => node)
    wrap(dir.node, 'mknod', (parent) => parent)
    wrap(dir.node, 'rename', (node, parent) => parent)
    wrap(dir.node, 'unlink', (parent) => parent)
    wrap(dir.node, 'rmdir', (parent) => parent)
  }

  inside(node) {
    const root = (this.node ??= this.core.FS.lookupPath(this.base).node)
    while (node !== root && node.parent !== node) node = node.parent
    return node === root
  }

  // Games write a save as several files in a row. Wait for a short silence, but not for long.
  schedule() {
    if (!this.changed) {
      this.changed = true
      this.since = performance.now()
      this.report('saving')
    }
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.sync(), performance.now() - this.since > 2000 ? 0 : 200)
  }

  async sync() {
    if (this.running) return this.running // It looks for further changes before it ends.
    this.running = this.copy()
    try {
      await this.running
      this.report('saved')
    } catch (error) {
      this.changed = false // The next change tries everything again.
      this.report('failed', error.name === 'QuotaExceededError' ? 'the disk or the browser storage is full' : error.message)
    } finally {
      this.running = null
    }
  }

  async copy() {
    while (this.changed) {
      this.changed = false
      this.since = performance.now()
      const files = this.list()
      for (const [path, node] of files) {
        const isFolder = this.core.FS.isDir(node.mode)
        const version = isFolder ? 0 : (node.version ?? 0)
        const stored = this.stored.get(path)
        if (stored?.node === node && stored.version === version) continue
        if (isFolder) await enter(this.root, path.split('/'), true)
        else await writeFile(this.root, path, node.contents.slice(0, node.usedBytes))
        this.stored.set(path, { node, version })
      }
      // New files are in place before old ones go, so a renamed file is never missing.
      for (const path of [...this.stored.keys()].reverse()) {
        if (files.has(path) || this.changed) continue
        await remove(this.root, path)
        this.stored.delete(path)
      }
    }
  }

  list() {
    const files = new Map()
    const add = (node, prefix) => {
      for (const [name, child] of Object.entries(node.contents)) {
        const path = prefix + name
        if (skip(path)) continue
        files.set(path, child)
        if (this.core.FS.isDir(child.mode)) add(child, path + '/')
      }
    }
    add(this.core.FS.lookupPath(this.base).node, '')
    return files
  }
}
