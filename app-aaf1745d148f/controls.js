// All input for the game. Keyboard, gamepads and touch are merged into the shared memory the emulator
// reads: [0] buttons as in the PSP's sceCtrl, [1] and [2] the analog stick, up positive, [3] pause.
import { showState, touchPad } from './touch.js'

const axis = 32767

const keys = {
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
const stickKeys = { KeyI: [0, 1], KeyK: [0, -1], KeyJ: [-1, 0], KeyL: [1, 0] }

// By index in the "standard" mapping: bottom, right, left, top, L1, R1, L2, R2, back, start, and after
// the two stick buttons the d-pad's up, down, left, right.
const padButtons = [
  0x4000, 0x2000, 0x8000, 0x1000, 0x100, 0x200, 0x100, 0x200, 0x1, 0x8, 0, 0, 0x10, 0x40, 0x80, 0x20,
]

// Ignore the area around the centre and spread the rest, so that movement starts from zero. Worn sticks
// do not quite reach 1, so 0.95 already counts as full.
export function shapeStick(x, y, dead = 0.15, full = 0.95) {
  const reach = Math.hypot(x, y)
  if (reach <= dead) return [0, 0]
  const scale = Math.min(1, (reach - dead) / (full - dead)) / reach
  return [x * scale, y * scale]
}

const neutral = { mask: 0, x: 0, y: 0 }

// Buttons add up. The stick pushed furthest wins, the first one if they are equal.
function merge(states) {
  const result = { ...neutral }
  for (const { mask, x, y } of states) {
    result.mask |= mask
    if (Math.hypot(x, y) > Math.hypot(result.x, result.y)) Object.assign(result, { x, y })
  }
  return result
}

const shaped = ({ mask, x, y }) => {
  const [sx, sy] = shapeStick(x, y)
  return { mask, x: sx, y: sy }
}

function readPad({ buttons, axes }) {
  const mask = padButtons.reduce((held, bit, i) => (buttons[i]?.pressed ? held | bit : held), 0)
  return shaped({ mask, x: axes[0] ?? 0, y: -(axes[1] ?? 0) })
}

// `player` is the element that shows the on-screen controls in `touchRoot`, and `pad` the drawn controller that names
// the keys. `playing` tells whether a
// program runs, `toggleFullscreen` is called for the F key, `rewind` when the R key goes down or up, and `notice`
// shows a short message.
export function createControls({ player, touchRoot, pad, playing, toggleFullscreen, rewind, notice }) {
  let input = null
  let keyboard = neutral
  let pads = neutral
  let touch = neutral
  let mouse = neutral // On the drawn controller
  let polling = 0
  let refused = false
  const held = new Set()

  function send() {
    const state = merge([keyboard, pads, touch, mouse])
    showState(touchRoot, state)
    showState(pad, state)
    if (!input) return
    const { mask, x, y } = state
    Atomics.store(input, 0, mask)
    Atomics.store(input, 1, Math.round(x * axis))
    Atomics.store(input, 2, Math.round(y * axis))
  }

  const screenPad = touchPad(touchRoot, playing, (touches) => {
    touch = merge(touches.map(shaped))
    send()
  })
  const drawnPad = touchPad(pad, playing, (touches) => {
    mouse = merge(touches.map(shaped))
    send()
  })
  pad.addEventListener('pointerdown', (event) => {
    if (event.button || !playing() || !event.target.closest('[data-action=rewind]')) return
    event.target.setPointerCapture(event.pointerId)
    holdRewind(true)
  })
  for (const type of ['pointerup', 'pointercancel']) pad.addEventListener(type, () => holdRewind(false))
  pad.addEventListener('click', (event) => event.target.closest('[data-action=fullscreen]') && toggleFullscreen())
  // The keys' names on this keyboard: Q is A on a French one.
  navigator.keyboard?.getLayoutMap().then((names) => {
    for (const key of pad.querySelectorAll('[data-code]'))
      if (names.has(key.dataset.code)) key.querySelector('text').textContent = names.get(key.dataset.code).toUpperCase()
  }, () => {})
  function showTouch(show) {
    if (touchRoot.hidden === !show) return
    touchRoot.hidden = !show
    player.classList.toggle('touching', show)
    if (!show) screenPad.release()
  }

  function readKeys() {
    keyboard = { mask: 0, x: 0, y: 0 }
    for (const code of held) {
      keyboard.mask |= keys[code] ?? 0
      keyboard.x += stickKeys[code]?.[0] ?? 0
      keyboard.y += stickKeys[code]?.[1] ?? 0
    }
    send()
  }
  let rewinding = false
  function holdRewind(now) {
    if (rewinding === now) return
    rewinding = now
    pad.querySelector('[data-action=rewind]').classList.toggle('active', now)
    rewind(now)
  }
  function releaseKeys() {
    held.clear()
    holdRewind(false)
    readKeys()
  }

  addEventListener('keydown', (event) => {
    // macOS sends no keyup for keys released while Command is down.
    if (event.ctrlKey || event.metaKey || event.altKey) return releaseKeys()
    if (event.target instanceof Element && event.target.closest('dialog, input, select, textarea')) return
    if (event.code === 'KeyF') {
      event.preventDefault()
      if (!event.repeat) toggleFullscreen()
      return
    }
    if (event.code === 'KeyR' && playing()) {
      event.preventDefault()
      return holdRewind(true)
    }
    if (!playing() || !(event.code in keys || event.code in stickKeys)) return
    if (event.code === 'Enter' && event.target instanceof HTMLButtonElement) return
    event.preventDefault()
    showTouch(false)
    held.add(event.code)
    readKeys()
  })
  addEventListener('keyup', (event) => {
    if (event.code === 'KeyR') holdRewind(false)
    if (held.delete(event.code)) readKeys()
  })

  // Runs once per frame while a usable gamepad is connected and the game is not paused.
  function poll() {
    const active = playing() && input && !Atomics.load(input, 3) && !document.hidden
    const usable = active
      ? navigator.getGamepads().filter((pad) => pad?.connected && pad.mapping === 'standard')
      : []
    cancelAnimationFrame(polling)
    polling = usable.length ? requestAnimationFrame(poll) : 0
    const now = merge(usable.map(readPad))
    if (now.mask === pads.mask && now.x === pads.x && now.y === pads.y) return
    // A stick that does not rest quite in the middle must not count as use.
    if (now.mask & ~pads.mask || Math.hypot(now.x, now.y) > 0.5) showTouch(false)
    pads = now
    send()
  }
  function checkPads() {
    if (!refused && navigator.getGamepads().some((pad) => pad?.connected && pad.mapping !== 'standard')) {
      refused = true
      notice('This gamepad is not supported')
    }
    poll()
  }
  addEventListener('gamepadconnected', checkPads)
  addEventListener('gamepaddisconnected', poll)

  function release() {
    screenPad.release()
    drawnPad.release()
    releaseKeys()
  }
  addEventListener('blur', release)
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) release()
    poll()
  })

  // Showing the controls moves the page's buttons, so a tap on one of those counts only once it is done.
  player.addEventListener('pointerdown', (event) => {
    if (event.pointerType === 'touch' && !event.target.closest('button')) showTouch(true)
  })
  player.addEventListener('click', (event) => event.pointerType === 'touch' && showTouch(true))
  showTouch(matchMedia('(any-hover: none)').matches)

  return {
    // The emulator has shared its memory.
    attach(shared) {
      input = shared
      send()
    },
    // The program started, stopped, was paused or goes on.
    refresh: checkPads,
  }
}
