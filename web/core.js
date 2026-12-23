import { openDisc } from './disc.js'

// The module worker. It loads the emulator, hands the canvas to the render thread and then only serves
// file reads and thread starts, so nothing here depends on the page's own thread.
const module = '/build/rippleppsspp.js'
const send = (message) => postMessage(message)
const fail = (error) => send({ type: 'error', message: String(error?.message ?? error) })

async function start({ canvas, file, name, options = {} }) {
  const { default: createPPSSPP } = await import(module)
  const core = await createPPSSPP({
    // The asset package is otherwise looked for next to this script.
    locateFile: (path) => new URL(path, new URL(module, location.href)).href,
    onRipple: send,
    onAbort: fail,
    print: (line) => send({ type: 'log', line }),
    printErr: (line) => send({ type: 'log', line }),
  })
  const { FS, WORKERFS, GL } = core
  send({
    type: 'shared',
    buffer: core.HEAPU8.buffer,
    stats: core._ripple_stats(),
    input: core._ripple_input(),
    sound: core._ripple_sound(),
  })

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

  // Emscripten expects page elements here. An OffscreenCanvas has no id, so register it by hand.
  const shared = core._malloc(12)
  new Int32Array(core.HEAPU8.buffer, shared, 3).set([canvas.width, canvas.height, 0])
  GL.offscreenCanvases.canvas = { offscreenCanvas: canvas, canvasSharedPtr: shared, id: 'canvas' }

  if (options.captures) {
    const captures = core.stringToNewUTF8(options.captures.join())
    const presses = core.stringToNewUTF8(options.presses ?? '')
    core._ripple_script(captures, presses, options.clock ?? 0)
    core._free(captures)
    core._free(presses)
  }

  const path = core.stringToNewUTF8('/disc/' + safe)
  const result = core._ripple_start(
    path, canvas.width, canvas.height, options.cpu === 'interpreter' ? 1 : 0, options.unthrottled ? 1 : 0)
  core._free(path)
  if (result) throw Error('Could not start the render thread (error ' + result + ')')
}

addEventListener('message', ({ data }) => {
  if (data?.type === 'start') start(data).catch(fail)
})
