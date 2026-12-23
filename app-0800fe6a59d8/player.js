import { checkFile } from './check.js'
import { createControls } from './controls.js'
import { createPointing } from './pointing.js'
import { createRecorder } from './recorder.js'
import { createSaves } from './saves.js'

const $ = (id) => document.getElementById(id)
const query = new URLSearchParams(location.search)

const states = ['booting', 'running', 'stopped', 'error']

let worker = null
let loaded = null // Percent of the emulator, or null once it is there.
let stats = null
let input = null
let shared = null
let phase = 'idle' // idle, starting, started, exited, error
let startedAt = null
let program = ''
let sound = null // { context, node, gain }
let muted = false
const captures = [] // Exact pictures and sound, for checks/pictures.mjs
let stencil = null
let jitReport = ''
const labLog = [] // Hashes and times from exact runs, for lab/
const errors = []
const log = []
let pausedByHand = false
let current = ['', ''] // The status text and its kind.
let noticeTimer = 0

function show(text, kind) {
  $('status').textContent = text
  $('status').title = text
  $('status').className = kind
}

function status(text, kind = '') {
  current = [text, kind]
  show(text, kind)
}

// Shows a message for a while in place of the current status.
function notice(text) {
  show(text, current[1])
  clearTimeout(noticeTimer)
  noticeTimer = setTimeout(() => show(...current), 6000)
}

function showError(message) {
  $('error').textContent = message
  $('error').hidden = false
}

// The canvas can be handed over only once, so any later failure needs a reload.
function fail(message) {
  phase = 'error'
  errors.push(message)
  showError(message)
  status('Stopped by an error', 'bad')
  showLoading()
  $('pause').disabled = true
  $('reload').hidden = !worker
  controls.refresh()
}

function readStats() {
  if (!stats) return null
  const at = (index) => Atomics.load(stats, index)
  return {
    frames: at(0),
    emulatedMs: at(1),
    vblanks: at(2),
    loops: at(3),
    renderUs: at(4) >>> 0,
    soundDropped: at(6),
    soundRepeatedMs: at(19),
    soundUnderruns: at(7),
    soundPeak: at(8),
    slowestUs: at(9),
    discKB: at(10),
    jitBlocks: at(11),
    jitMs: at(12),
    jitLongestUs: at(13),
    pointing: at(14) !== 0,
    scale: at(15),
    rewinding: at(16) !== 0,
    longestSnapshotUs: at(17),
    longestRewindUs: at(18),
    state: states[at(5)] ?? 'unknown',
  }
}

function coreUrl() {
  const url = new URL(query.get('core') || './app-0800fe6a59d8/core.js', location.href)
  if (url.origin !== location.origin) throw Error('The core must come from the same origin.')
  return url
}

// Chrome only lets a page make sound after the user has done something on it. Opening a file counts,
// and any later key or click tries again.
async function openSound() {
  const context = new AudioContext({ sampleRate: 44100, latencyHint: 'interactive' })
  const gain = new GainNode(context, { gain: muted ? 0 : 1 })
  gain.connect(context.destination)
  sound = { context, gain, node: null }
  await context.audioWorklet.addModule(new URL('./audio.js', import.meta.url))
  sound.node = new AudioWorkletNode(context, 'psp-sound', { numberOfInputs: 0, outputChannelCount: [2] })
  sound.node.onprocessorerror = () => fail('The sound output stopped working.')
  sound.node.connect(gain)
  connectSound()
}

function connectSound() {
  if (!sound?.node || !shared) return
  sound.node.port.postMessage(shared)
}

function wakeSound() {
  if (sound?.context.state === 'suspended' && phase === 'started' && !Atomics.load(input, 3))
    sound.context.resume().catch(() => {})
}
addEventListener('pointerdown', wakeSound)
addEventListener('keydown', wakeSound)

function showLoading() {
  if (phase === 'idle') status(loaded === null ? 'Ready' : `Loading the emulator, ${loaded}%`)
  $('loading').hidden = loaded === null || phase !== 'starting'
  $('progress').value = loaded ?? 100
}

function receive({ data }) {
  switch (data?.type) {
    case 'loading':
    case 'loaded':
      loaded = data.percent ?? null
      showLoading()
      break
    case 'shared':
      stats = new Int32Array(data.buffer, data.stats, 24)
      input = new Int32Array(data.buffer, data.input, 4)
      if (data.sound !== undefined) {
        shared = { buffer: data.buffer, stats: data.stats, input: data.input, sound: data.sound }
        connectSound()
      }
      controls.attach(input)
      pointing.attach(new Int32Array(data.buffer, data.input + 16, 4))
      break
    case 'started':
      if (phase !== 'starting') break
      phase = 'started'
      startedAt = performance.now()
      status(program, 'on')
      $('pause').disabled = !input
      updatePause()
      break
    case 'font': // One of the two large ones, on first use. The game waits for it.
      if (phase === 'error') break
      if (data.state === 'failed') showError('A PSP font could not be downloaded, so some text may be missing. Check your connection, then open the game again.')
      else status(data.state === 'loading' ? 'Downloading a PSP font for this game' : phase === 'started' ? program : `Starting ${program}`, phase === 'started' ? 'on' : undefined)
      break
    case 'log': {
      const line = String(data.line).slice(0, 2000)
      log.push(line)
      if (log.length > 500) log.shift()
      console.debug(line)
      break
    }
    case 'slots':
    case 'state':
    case 'storage': {
      const problem = receiveSaves(data)
      if (problem) showError(problem)
      break
    }
    case 'capture':
    case 'memory':
      captures.push(data)
      break
    case 'hash':
    case 'mark':
      labLog.push(data)
      break
    case 'jit':
      jitReport = data.text
      break
    case 'input':
      recorder?.add(data.event)
      break
    case 'stencil':
      stencil = data
      break
    case 'rewind':
      $('rewind').hidden = data.seconds === null
      if (data.seconds !== null)
        $('rewind').textContent = `◀◀ ${data.seconds.toFixed(0)} s${data.end ? ' · as far as it goes' : ''}`
      break
    case 'exit':
      if (phase === 'error') break
      phase = 'exited'
      status('The program ended')
      $('pause').disabled = true
      controls.refresh()
      break
    case 'error':
      fail(String(data.message))
      break
  }
}

// The emulator is large, so its worker starts loading it right away.
function load() {
  const url = coreUrl()
  worker = new Worker(url, { type: 'module' })
  worker.onmessage = receive
  worker.onmessageerror = () => fail('The emulator sent a message this page cannot read.')
  worker.onerror = (event) =>
    // Failing to load the script gives an event without any message.
    fail(
      event.message
        ? `${event.message} (${event.filename}:${event.lineno})`
        : `The emulator could not be loaded from ${url.pathname}.`,
    )
}

function start(file, options = {}) {
  if (!crossOriginIsolated) throw Error('This page is not cross-origin isolated.')
  if (phase !== 'idle') throw Error('A program was already opened. Reload the page first.')
  if (!file?.size) throw Error('This file is empty or cannot be read.')

  program = file.name || 'Program'
  phase = 'starting'
  $('welcome').hidden = true
  $('error').hidden = true
  $('choose').disabled = $('file').disabled = true
  $('reload').hidden = false
  status(`Starting ${program}`)
  showLoading()
  document.activeElement?.blur()
  $('screen').focus({ preventScroll: true })

  openSound().catch((error) => fail(`Sound could not be started: ${error.message}`))
  const canvas = $('screen').transferControlToOffscreen()
  worker.postMessage({ type: 'start', canvas, file, name: program, options }, [canvas])
}

async function open(file) {
  if (!file) return
  if (phase !== 'idle') {
    showError('A program is already open. Choose “Open another” first, which reloads the page.')
    return
  }
  try {
    const warning = await checkFile(file)
    recorder?.open(file.name)
    start(file, {
      cpu: ['ir', 'interpreter'].includes(query.get('cpu')) ? query.get('cpu') : 'jit',
      unthrottled: query.has('unthrottled'),
      rewind: !recorder && !window.rippleOptions?.lab,
      // Exact runs keep the PSP's own resolution, because a game can read back what it has drawn.
      scale: recorder || window.rippleOptions?.lab ? 1 : Number($('scale').value),
      ...window.rippleOptions,
      ...(recorder && { lab: { ...recorder.lab, ...window.rippleOptions?.lab } }), // Set by checks before a file is opened.
    })
    if (warning) showError(warning)
  } catch (error) {
    if (phase === 'idle') showError(error.message)
    else fail(error.message)
  }
}

// The game rests while the user paused it, the tab is hidden or the saves are open.
function updatePause() {
  if (phase !== 'started' || !input) return
  const paused = pausedByHand || document.hidden || $('savesDialog').open
  Atomics.store(input, 3, Number(paused))
  $('pause').textContent = paused ? 'Resume' : 'Pause'
  $('pause').ariaPressed = String(paused)
  const change = paused ? sound?.context.suspend() : sound?.context.resume()
  change?.catch(() => {}) // Chrome may still wait for a key or click, see wakeSound.
  controls.refresh()
}
document.addEventListener('visibilitychange', updatePause)

async function toggleFullscreen() {
  try {
    if (document.fullscreenElement) await document.exitFullscreen()
    else await $('player').requestFullscreen()
  } catch {
    notice('Full screen is not available')
  }
}
document.addEventListener('fullscreenchange', () => {
  const full = Boolean(document.fullscreenElement)
  $('fullscreen').textContent = full ? 'Exit full screen' : 'Full screen'
  $('fullscreen').ariaPressed = String(full)
  wakePointer()
})

// Full screen hides the pointer and the bar until the mouse moves or the picture is touched.
let idleTimer = 0
let pointer = ''
function wakePointer() {
  clearTimeout(idleTimer)
  $('player').classList.remove('idle')
  if (document.fullscreenElement)
    idleTimer = setTimeout(() => $('player').classList.add('idle'), 2000)
}
for (const type of ['pointermove', 'pointerdown'])
  $('player').addEventListener(type, (event) => {
    if (event.target.closest('#touch')) return
    // Chrome also reports moves when only the page under the pointer changed.
    const position = `${event.screenX} ${event.screenY}`
    if (type === 'pointermove' && position === pointer) return
    pointer = position
    // The bar would cover the game's own buttons. The F key leaves full screen.
    if (pointing.active()) $('player').classList.add('idle')
    else wakePointer()
  })

const controls = createControls({
  player: $('player'),
  touchRoot: $('touch'),
  pad: $('pad'),
  playing: () => phase === 'started',
  toggleFullscreen,
  rewind(held) {
    if (held && recorder) return notice('A recording cannot go back in time')
    worker.postMessage({ type: 'rewind', held })
  },
  notice,
})

// In a few games the mouse moves the cursor: see host/pointing.cpp.
const pointing = createPointing($('screen'), () => phase === 'started' && !Atomics.load(input, 3) && Atomics.load(stats, 14))

const recorder = query.has('record') ? createRecorder($('replay'), () => readStats().emulatedMs / 1000) : null
// Loading a state would jump back in time, which a replay cannot follow.
$('saves').hidden = Boolean(recorder)

const receiveSaves = createSaves({
  ask: (load, slot) => worker.postMessage({ type: 'state', load, slot }),
  // Once a program is open, the emulator works on its own copy of the files.
  canImport: () => phase === 'idle',
})

// How much finer than the PSP the picture is drawn. This browser remembers it.
const scaleKey = 'ripple-scale'
$('scale').hidden = Boolean(recorder)
try {
  if (/^[1-4]$/.test(localStorage.getItem(scaleKey))) $('scale').value = localStorage.getItem(scaleKey)
} catch {
  // Site data is blocked. The setting still works until the page closes.
}
$('scale').onchange = () => {
  const scale = Number($('scale').value)
  if (phase === 'starting' || phase === 'started') worker.postMessage({ type: 'scale', scale })
  if (phase === 'started' && Atomics.load(input, 3)) notice('The new resolution shows once the game continues')
  try {
    localStorage.setItem(scaleKey, scale)
  } catch {}
  $('screen').focus({ preventScroll: true })
}

$('savesDialog').addEventListener('toggle', updatePause)
$('savesDialog').addEventListener('close', () => $('screen').focus({ preventScroll: true }))

$('choose').onclick = () => $('file').click()
$('file').onchange = () => {
  open($('file').files[0])
  $('file').value = ''
}
$('reload').onclick = () => location.reload()
$('pause').onclick = () => {
  pausedByHand = !pausedByHand
  updatePause()
  $('screen').focus({ preventScroll: true })
}
$('fullscreen').onclick = () => {
  toggleFullscreen()
  $('screen').focus({ preventScroll: true })
}
$('sound').onclick = () => {
  muted = !muted
  if (sound) sound.gain.gain.setTargetAtTime(muted ? 0 : 1, sound.context.currentTime, 0.01)
  $('sound').textContent = muted ? 'Sound off' : 'Sound on'
  $('sound').ariaPressed = String(!muted)
  $('screen').focus({ preventScroll: true })
}

const hasFiles = (event) => event.dataTransfer?.types.includes('Files')
addEventListener('dragover', (event) => {
  if (!hasFiles(event)) return
  event.preventDefault()
  $('drop').hidden = phase !== 'idle'
})
addEventListener('dragleave', (event) => {
  if (!event.relatedTarget) $('drop').hidden = true
})
addEventListener('drop', (event) => {
  if (!hasFiles(event)) return
  event.preventDefault()
  $('drop').hidden = true
  if (crossOriginIsolated) open(event.dataTransfer.files[0])
})

let last = null
setInterval(() => {
  const now = readStats()
  if (!now || phase === 'idle') return
  const time = performance.now()
  if (now.rewinding || last?.rewinding) $('stats').textContent = `${(now.emulatedMs / 1000).toFixed(0)} s`
  else if (last && now.emulatedMs >= last.emulatedMs) {
    const wall = time - last.time
    const fps = ((now.frames - last.frames) * 1000) / wall
    const speed = ((now.emulatedMs - last.emulatedMs) * 100) / wall
    $('stats').textContent =
      `${fps.toFixed(0)} fps · ${speed.toFixed(0)}% speed · ${(now.emulatedMs / 1000).toFixed(0)} s`
  }
  last = { ...now, time }
}, 1000)

// `stats()` and `input` are null until the core has shared its memory.
window.ripple = {
  start,
  stats: readStats,
  get input() {
    return input
  },
  get phase() {
    return phase
  },
  get startedAt() {
    return startedAt
  },
  captures,
  labLog,
  get jitReport() {
    return jitReport
  },
  get raw() {
    return stats
  },
  get stencil() {
    return stencil
  },
  get sound() {
    return sound
  },
  errors,
  log,
}

if (crossOriginIsolated) {
  $('choose').disabled = $('file').disabled = false
  status('Ready')
  try {
    load()
  } catch (error) {
    fail(error.message)
  }
} else {
  showError(
    'The player needs a current desktop Chrome with cross-origin isolation, which is not available here. ' +
      'Reload the page to try again. A private window or an extension may block it.',
  )
  status('Unavailable', 'bad')
}
