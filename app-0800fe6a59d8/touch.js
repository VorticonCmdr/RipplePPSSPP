// The on-screen controls: which buttons the fingers hold, and how far they push the stick.

const diagonal = Math.sin(Math.PI / 8) // Eight equal directions.

const offset = (event, { left, top, width, height }) => [
  (event.clientX - left) / (width / 2) - 1,
  1 - (event.clientY - top) / (height / 2),
]

// The whole cross is one control, so a finger can slide between directions and past its edge.
function direction(x, y) {
  const reach = Math.hypot(x, y)
  if (reach < 0.18) return 0
  let mask = 0
  if (Math.abs(x) > reach * diagonal) mask |= x < 0 ? 0x80 : 0x20
  if (Math.abs(y) > reach * diagonal) mask |= y < 0 ? 0x40 : 0x10
  return mask
}

function read(control, event) {
  if (control.dataset.button) return { mask: Number(control.dataset.button), x: 0, y: 0 }
  const [x, y] = offset(event, control.getBoundingClientRect())
  if (control.classList.contains('dpad')) return { mask: direction(x, y), x: 0, y: 0 }
  return { mask: 0, x, y }
}

// Lights up what is held on a drawn controller, whether by a finger, a key or a gamepad.
export function showState(root, { mask, x, y }) {
  for (const button of root.querySelectorAll('[data-button]'))
    button.classList.toggle('active', Boolean(mask & button.dataset.button))
  for (const key of root.querySelectorAll('[data-axis]')) {
    const [kx, ky] = key.dataset.axis.split(',')
    key.classList.toggle('active', x * kx + y * ky > 0.35)
  }
  const reach = Math.max(1, Math.hypot(x, y))
  const nub = root.querySelector('.nub')
  nub.style.translate = x || y ? `${(x / reach) * 60}% ${(-y / reach) * 60}%` : ''
  nub.classList.toggle('active', Boolean(x || y))
}

// Calls `changed` with all current touches after every change.
export function touchPad(root, playing, changed) {
  const touches = new Map()

  const update = () => changed([...touches.values()])

  root.addEventListener('pointerdown', (event) => {
    const control = event.target.closest('.dpad, .stick') ?? event.target.closest('[data-button]')
    if (!control || event.button !== 0 || !playing()) return
    event.preventDefault()
    control.setPointerCapture(event.pointerId)
    touches.set(event.pointerId, read(control, event))
    update()
  })
  root.addEventListener('pointermove', (event) => {
    if (!touches.has(event.pointerId)) return
    touches.set(event.pointerId, read(event.target, event)) // The target is what captured the pointer.
    update()
  })
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'])
    root.addEventListener(type, (event) => touches.delete(event.pointerId) && update())
  root.addEventListener('contextmenu', (event) => event.preventDefault())

  return {
    release() {
      touches.clear()
      update()
    },
  }
}
