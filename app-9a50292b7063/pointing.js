// The mouse in games that support it, shared with host/pointing.cpp: [0] and [1] the place on the PSP's
// screen in sixteenths of a pixel, or -16, [2] how often the left button changed, [3] steps of the wheel.
const panelTop = 238 / 272 // Below this, Lemmings shows buttons and not its own cursor.
const wheelStep = 60 // Pixels. One notch of a wheel is about 100, and a trackpad sends many small moves.

export function createPointing(screen, available) {
  let mouse = null
  let wheel = 0

  const active = () => Boolean(mouse && available())
  const isDown = () => Atomics.load(mouse, 2) & 1

  function place(event) {
    const { left, top, width, height } = screen.getBoundingClientRect()
    const x = (event.clientX - left) / width
    const y = (event.clientY - top) / height
    const inside = x >= 0 && x < 1 && y >= 0 && y < 1
    Atomics.store(mouse, 0, inside ? Math.round(x * 480 * 16) : -16)
    Atomics.store(mouse, 1, inside ? Math.round(y * 272 * 16) : -16)
    screen.style.cursor = y < panelTop ? 'none' : 'pointer'
  }
  function leave() {
    if (!mouse) return
    Atomics.store(mouse, 0, -16)
    Atomics.store(mouse, 1, -16)
    screen.style.cursor = ''
  }
  function release() {
    if (mouse && isDown()) Atomics.add(mouse, 2, 1)
  }

  screen.addEventListener('pointermove', (event) => {
    if (event.pointerType !== 'mouse') return
    if (active()) place(event)
    else leave()
  })
  screen.addEventListener('pointerdown', (event) => {
    if (event.pointerType !== 'mouse' || event.button !== 0 || !active() || isDown()) return
    screen.setPointerCapture(event.pointerId)
    place(event)
    Atomics.add(mouse, 2, 1)
  })
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) screen.addEventListener(type, release)
  screen.addEventListener('pointerleave', leave)
  addEventListener('blur', () => {
    release()
    leave()
  })
  screen.addEventListener(
    'wheel',
    (event) => {
      if (!active() || event.ctrlKey) return // With Ctrl, or two fingers apart, the page zooms.
      event.preventDefault()
      const pixels = event.deltaMode === WheelEvent.DOM_DELTA_PIXEL ? event.deltaY : event.deltaY * wheelStep
      if (pixels * wheel < 0) wheel = 0
      wheel += pixels
      const steps = Math.trunc(wheel / wheelStep)
      wheel -= steps * wheelStep
      if (steps) Atomics.add(mouse, 3, Math.sign(steps)) // A fast turn must not run past several skills at once.
    },
    { passive: false },
  )

  return {
    // The emulator has shared its memory.
    attach(shared) {
      mouse = shared
    },
    active,
  }
}
