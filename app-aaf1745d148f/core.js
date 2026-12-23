import { openDisc } from './disc.js'
import { claim, MemoryStick, openRoot } from './memstick.js'

// The module worker. It loads the emulator, hands the canvas to the render thread and then only serves
// file reads and thread starts, so nothing here depends on the page's own thread.
const module = new URL('../core-3ab355ca54f4/rippleppsspp.js', import.meta.url).href // build.py site changes the folder.
const send = (message) => postMessage(message)
const fail = (error) => send({ type: 'error', message: String(error?.message ?? error) })

const memstick = '/memstick'
const slotCount = 5
let stick = null
let slots = () => {}
let core = null

// Both large files together, unpacked. Only for the progress display, so roughly right is enough.
const downloadSize = 16e6

// The PSP's Japanese and Korean fonts, almost as large as the rest of the download. host/CMakeLists.txt leaves them out.
const largeFonts = ['jpn0.pgf', 'kr0.pgf']

// Loading begins with the page, not with the first program: on a slow line it takes a minute.
const loading = load()
loading.then(() => send({ type: 'loaded' }), fail)

async function load() {
  const plainFetch = fetch
  let received = 0
  let shown = 0
  const count = async (response) => {
    // A copy, so that Chrome still compiles the original while it arrives.
    for await (const chunk of response.clone().body) {
      received += chunk.length
      const percent = Math.min(99, Math.floor((received / downloadSize) * 100))
      if (percent > shown) send({ type: 'loading', percent: (shown = percent) })
    }
  }
  globalThis.fetch = async (...args) => {
    const response = await plainFetch(...args)
    count(response).catch(() => {}) // Emscripten reports the error.
    return response
  }
  try {
    const { default: createPPSSPP } = await import(module)
    core = await create(createPPSSPP)
    for (const name of largeFonts) addOnFirstUse('/assets/flash0/font', name)
  } catch (error) {
    console.error(error)
    throw Error('The emulator could not be loaded. Check your connection and reload the page.')
  } finally {
    globalThis.fetch = plainFetch
  }
}

// A file that is fetched when the emulator first asks for its size or contents. It waits meanwhile, and so
// does the game. This worker may wait for a request, because nothing else depends on it.
function addOnFirstUse(folder, name) {
  const { FS } = core
  const path = `${folder}/${name}`
  if (FS.analyzePath(path).exists) return // An older build in lab/, with all files inside.
  const node = FS.create(path, 0o444)
  let bytes = null
  const read = () => {
    if (bytes) return bytes
    send({ type: 'font', state: 'loading' })
    const request = new XMLHttpRequest()
    request.open('GET', new URL(name, module), false)
    request.responseType = 'arraybuffer'
    try {
      request.send()
    } catch {
      // Offline. The status is 0 then.
    }
    if (request.status !== 200) {
      send({ type: 'font', state: 'failed' })
      throw new FS.ErrnoError(29) // EIO. Without it, the game has to do without this font.
    }
    send({ type: 'font', state: 'loaded' })
    return (bytes = new Uint8Array(request.response))
  }
  Object.defineProperty(node, 'contents', { get: read })
  Object.defineProperty(node, 'usedBytes', { get: () => read().length })
}

const create = (createPPSSPP) =>
  createPPSSPP({
    // The asset package is otherwise looked for next to this script.
    locateFile: (path) => new URL(path, module).href,
    onRipple: receive,
    onAbort: fail,
    print: (line) => send({ type: 'log', line }),
    printErr: (line) => send({ type: 'log', line }),
  })

async function start({ canvas, file, name, options = {} }) {
  try {
    await loading
  } catch {
    return // Already reported.
  }
  const { FS, WORKERFS, GL } = core
  send({
    type: 'shared',
    buffer: core.HEAPU8.buffer,
    stats: core._ripple_stats(),
    input: core._ripple_input(),
    sound: core._ripple_sound(),
  })

  FS.mkdir(memstick)
  // A repeatable run starts with an empty Memory Stick and leaves the player's alone.
  if (!options.lab) await openStick()

  // WORKERFS shows the file to the emulator without copying it. The reading itself is ours.
  const disc = openDisc(file)
  const stats = new Int32Array(core.HEAPU8.buffer, core._ripple_stats(), 16)
  WORKERFS.stream_ops.read = (_, target, offset, length, position) => {
    const count = disc.read(target, offset, length, position)
    stats[10] = disc.loaded >> 10
    return count
  }
  const safe = name.replace(/[^\w. ()[\]-]/g, '_')
  FS.mkdir('/disc')
  FS.mount(WORKERFS, { blobs: [{ name: safe, data: file }] }, '/disc')

  if (options.rewind) core._ripple_allow_rewind?.()
  canvas.width = 480 * options.scale
  canvas.height = 272 * options.scale

  // Emscripten expects page elements here. An OffscreenCanvas has no id, so register it by hand.
  const shared = core._malloc(12)
  new Int32Array(core.HEAPU8.buffer, shared, 3).set([canvas.width, canvas.height, 0])
  GL.offscreenCanvases.canvas = { offscreenCanvas: canvas, canvasSharedPtr: shared, id: 'canvas' }

  // Settings for exact, repeatable runs. host/lab.h lists them.
  for (const entry of Object.entries(options.lab ?? {})) {
    const [name, value] = entry.map((text) => core.stringToNewUTF8(String(text)))
    core._ripple_lab(name, value)
    core._free(name)
    core._free(value)
  }

  const path = core.stringToNewUTF8('/disc/' + safe)
  const result = core._ripple_start(
    path, canvas.width, canvas.height, ['ir', 'interpreter', 'jit'].indexOf(options.cpu), options.unthrottled ? 1 : 0)
  core._free(path)
  if (result) throw Error('Could not start the render thread (error ' + result + ')')
}

async function openStick() {
  await claim()
  stick = new MemoryStick(core, memstick, await openRoot(), (state, error) => {
    send({ type: 'storage', state, error })
    if (state === 'saved') slots()
  })
  await stick.load()
}

// Messages from the emulator go to the page. Some need an answer from the files first.
function receive(message) {
  send(message)
  if (message.type === 'started') {
    slots = () => send({ type: 'slots', slots: listSlots(message.prefix) })
    slots()
  }
}

// What the page shows for each save state: when it was made, and a small JPEG if there is one.
function listSlots(prefix) {
  const { FS } = core
  const base = `${memstick}/PSP/PPSSPP_STATE/${prefix}`
  return Array.from({ length: slotCount }, (_, slot) => {
    const state = `${base}_${slot}.ppst`
    if (!FS.analyzePath(state).exists) return null
    const picture = `${base}_${slot}.jpg`
    return {
      time: Number(FS.stat(state).mtime),
      picture: FS.analyzePath(picture).exists ? FS.readFile(picture) : null,
    }
  })
}

addEventListener('message', ({ data }) => {
  if (data?.type === 'start') start(data).catch(fail)
  if (data?.type === 'rewind') core._ripple_rewind?.(data.held ? 1 : 0)
  if (data?.type === 'scale') core._ripple_scale(data.scale)
  if (data?.type === 'state') core._ripple_state(data.load ? 1 : 0, data.slot)
})
