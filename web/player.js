const $ = (id) => document.getElementById(id)
const query = new URLSearchParams(location.search)

const states = ['booting', 'running', 'stopped', 'error']
const axis = 32767

const buttons = {
  ArrowUp: 0x10,
  ArrowRight: 0x20,
  ArrowDown: 0x40,
  ArrowLeft: 0x80,
  KeyX: 0x4000,
  KeyC: 0x2000,
  KeyS: 0x8000,
  KeyD: 0x1000,
  KeyQ: 0x100,
  KeyW: 0x200,
  Enter: 0x8,
  ShiftRight: 0x1,
  Backspace: 0x1,
}
const stick = { KeyI: [0, 1], KeyK: [0, -1], KeyJ: [-1, 0], KeyL: [1, 0] }

let worker = null
let stats = null
let input = null
let phase = 'idle' // idle, starting, started, exited, error
let startedAt = null
let program = ''
let capture = null // One exact frame, for checks/pictures.mjs
const errors = []
const log = []
const held = new Set()

function status(text, kind = '') {
  $('status').textContent = text
  $('status').title = text
  $('status').className = kind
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
  $('pause').disabled = true
  $('reload').hidden = !worker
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
    state: states[at(5)] ?? 'unknown',
  }
}

function coreUrl() {
  const url = new URL(query.get('core') || './core.js', location.href)
  if (url.origin !== location.origin) throw Error('The core must come from the same origin.')
  return url
}

function receive({ data }) {
  switch (data?.type) {
    case 'shared':
      stats = new Int32Array(data.buffer, data.stats, 16)
      input = new Int32Array(data.buffer, data.input, 4)
      sendInput()
      break
    case 'started':
      if (phase !== 'starting') break
      phase = 'started'
      startedAt = performance.now()
      status(program, 'on')
      $('pause').disabled = !input
      break
    case 'log': {
      const line = String(data.line).slice(0, 2000)
      log.push(line)
      if (log.length > 500) log.shift()
      console.debug(line)
      break
    }
    case 'capture':
      capture = data
      break
    case 'exit':
      if (phase === 'error') break
      phase = 'exited'
      status('The program ended')
      $('pause').disabled = true
      break
    case 'error':
      fail(String(data.message))
      break
  }
}

function start(file, options = {}) {
  if (!crossOriginIsolated) throw Error('This page is not cross-origin isolated.')
  if (phase !== 'idle') throw Error('A program was already opened. Reload the page first.')
  if (!file?.size) throw Error('This file is empty or cannot be read.')

  const url = coreUrl()
  program = file.name || 'Program'
  phase = 'starting'
  $('welcome').hidden = true
  $('error').hidden = true
  $('choose').disabled = $('file').disabled = true
  $('reload').hidden = false
  status(`Starting ${program}`)
  document.activeElement?.blur()
  $('screen').focus({ preventScroll: true })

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
  const canvas = $('screen').transferControlToOffscreen()
  worker.postMessage({ type: 'start', canvas, file, name: program, options }, [canvas])
}

function open(file) {
  if (!file) return
  if (phase !== 'idle') {
    showError('A program is already open. Choose “Open another” first, which reloads the page.')
    return
  }
  try {
    start(file, {
      cpu: query.get('cpu') === 'interpreter' ? 'interpreter' : 'ir',
      unthrottled: query.has('unthrottled'),
      captureMs: Number(query.get('capture') ?? 0),
    })
  } catch (error) {
    if (phase === 'idle') showError(error.message)
    else fail(error.message)
  }
}

function sendInput() {
  if (!input) return
  let mask = 0
  let x = 0
  let y = 0
  for (const code of held) {
    mask |= buttons[code] ?? 0
    x += stick[code]?.[0] ?? 0
    y += stick[code]?.[1] ?? 0
  }
  Atomics.store(input, 0, mask)
  Atomics.store(input, 1, x * axis)
  Atomics.store(input, 2, y * axis)
}

function releaseAll() {
  held.clear()
  sendInput()
}

addEventListener('keydown', (event) => {
  // macOS sends no keyup for keys released while Command is down.
  if (event.ctrlKey || event.metaKey || event.altKey) return releaseAll()
  if (phase !== 'started' || !(event.code in buttons || event.code in stick)) return
  if (event.code === 'Enter' && event.target instanceof HTMLButtonElement) return
  event.preventDefault()
  held.add(event.code)
  sendInput()
})
addEventListener('keyup', (event) => {
  if (held.delete(event.code)) sendInput()
})
addEventListener('blur', releaseAll)
document.addEventListener('visibilitychange', () => document.hidden && releaseAll())

$('choose').onclick = () => $('file').click()
$('file').onchange = () => {
  open($('file').files[0])
  $('file').value = ''
}
$('reload').onclick = () => location.reload()
$('pause').onclick = () => {
  const paused = !Atomics.load(input, 3)
  Atomics.store(input, 3, Number(paused))
  $('pause').textContent = paused ? 'Resume' : 'Pause'
  $('pause').ariaPressed = String(paused)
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
  if (!now) return
  const time = performance.now()
  if (last) {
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
  get capture() {
    return capture
  },
  errors,
  log,
}

if (crossOriginIsolated) {
  $('choose').disabled = $('file').disabled = false
  status('Ready')
} else {
  showError(
    'This page needs cross-origin isolation, which its server did not enable. ' +
      'Start it with “npm run serve” and open the address printed there.',
  )
  status('Unavailable', 'bad')
}
