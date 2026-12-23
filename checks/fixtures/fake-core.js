// A stand-in for web/core.js that follows the same contract without an emulator.
// This worker draws, and a nested worker emulates. Chrome offers requestAnimationFrame
// only to workers created by the page itself, not to nested ones.
//
// ?mode= selects a fault for proving that the check can fail:
//   flat        clears to one colour             still       draws one unmoving picture
//   page-bound  advances only on page heartbeats longtask    floods the page with work
//   error       reports an error while booting   throw       throws in the emulation worker
//   hang        never starts                     exit        ends after two seconds
//   blocking    draws in a nested worker that never returns to its event loop
// And one variation that should pass:
//   nested      draws in a nested worker too, paced by a timer
//
// page-bound also needs this file injected into the page, where it sends the heartbeats.

const scope = globalThis
const role = scope.document ? 'page' : scope.name || 'core'
const mode = scope.document ? '' : new URLSearchParams(location.search).get('mode') || 'ok'
const channel = 'fake-core-heartbeat'

const vertex = `#version 300 es
uniform float time;
out vec3 colour;
void main() {
  float corner = float(gl_VertexID) * 2.0944 + time;
  colour = vec3(gl_VertexID == 0, gl_VertexID == 1, gl_VertexID == 2);
  gl_Position = vec4(cos(corner) * 0.5, sin(corner) * 0.88, 0, 1);
}`
const fragment = `#version 300 es
precision mediump float;
in vec3 colour;
out vec4 result;
void main() { result = vec4(colour, 1); }`

function page() {
  const heartbeat = new BroadcastChannel(channel)
  setInterval(() => heartbeat.postMessage(0), 8)
}

function core() {
  onmessage = ({ data }) => {
    if (data.type !== 'start') return
    if (mode === 'hang') return
    if (mode === 'error') return postMessage({ type: 'error', message: 'Fake boot failure' })
    const buffer = new SharedArrayBuffer(4096)
    postMessage({ type: 'shared', buffer, stats: 256, input: 512 })
    postMessage({ type: 'log', line: `fake core: ${data.name}, ${data.file.size} bytes` })

    const spawn = (name) => new Worker(location.href, { type: 'module', name })
    const emulate = spawn('emulate')
    emulate.postMessage({ buffer, options: data.options })
    if (mode === 'nested' || mode === 'blocking') {
      const nested = spawn('render')
      nested.onmessage = () => postMessage({ type: 'started' })
      nested.postMessage({ buffer, canvas: data.canvas }, [data.canvas])
    } else {
      render(buffer, data.canvas)
      postMessage({ type: 'started' })
    }

    if (mode === 'longtask') {
      const line = Array.from({ length: 400000 }, (_, i) => ({ i }))
      setInterval(() => postMessage({ type: 'log', line }), 1000)
    }
    if (mode === 'exit') setTimeout(() => postMessage({ type: 'exit', code: 0 }), 2000)
  }
}

function emulate() {
  onmessage = ({ data: { buffer, options } }) => {
    const stats = new Int32Array(buffer, 256, 16)
    const input = new Int32Array(buffer, 512, 4)
    const speed = options.unthrottled ? 4 : 1
    let vblanks = 0
    const tick = () => {
      Atomics.add(stats, 3, 1)
      if (Atomics.load(input, 3)) return
      vblanks++
      Atomics.store(stats, 2, vblanks)
      Atomics.store(stats, 1, Math.round((vblanks * 1000) / 59.94))
    }
    Atomics.store(stats, 5, 1)
    if (mode === 'page-bound') {
      let before = performance.now()
      new BroadcastChannel(channel).onmessage = () => {
        if (performance.now() - before < 16) return
        before = performance.now()
        tick()
      }
      return
    }
    const crashAt = mode === 'throw' ? 90 : Infinity
    // Sleep for real, as an emulation thread does. This never returns to the event loop.
    const idle = new Int32Array(new SharedArrayBuffer(4))
    const period = 1000 / 59.94 / speed
    let due = performance.now()
    for (;;) {
      due += period
      const wait = due - performance.now()
      if (wait > 0) Atomics.wait(idle, 0, 0, wait)
      tick()
      if (vblanks === crashAt) throw Error('Fake emulation failure')
    }
  }
}

function render(buffer, canvas) {
  const stats = new Int32Array(buffer, 256, 16)
  const input = new Int32Array(buffer, 512, 4)
  const gl = canvas.getContext('webgl2')
  const program = gl.createProgram()
  for (const [type, source] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ]) {
    const shader = gl.createShader(type)
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    gl.attachShader(program, shader)
  }
  gl.linkProgram(program)
  gl.useProgram(program)
  const time = gl.getUniformLocation(program, 'time')
  const nested = mode === 'nested'
  const next = (callback) => (nested ? setTimeout(callback, 4) : requestAnimationFrame(callback))
  let shown = -1
  let ended = performance.now()
  const draw = () => {
    if (mode !== 'blocking') next(draw)
    const begun = performance.now()
    Atomics.add(stats, 4, Math.round((begun - ended) * 1000))
    const vblank = Atomics.load(stats, 2)
    if (vblank !== shown) {
      shown = vblank
      // Holding any button turns the background red, so input is visible too.
      gl.clearColor(Atomics.load(input, 0) ? 0.6 : 0.05, 0.1, 0.2, 1)
      gl.clear(gl.COLOR_BUFFER_BIT)
      gl.uniform1f(time, mode === 'still' ? 0 : vblank / 40)
      if (mode !== 'flat') gl.drawArrays(gl.TRIANGLES, 0, 3)
      Atomics.add(stats, 0, 1)
    }
    ended = performance.now()
  }
  const idle = new Int32Array(new SharedArrayBuffer(4))
  while (mode === 'blocking') {
    Atomics.wait(idle, 0, 0, 4)
    draw()
  }
  draw()
}

function nestedRender() {
  onmessage = ({ data: { buffer, canvas } }) => {
    postMessage('ready')
    render(buffer, canvas)
  }
}

;({ page, core, emulate, render: nestedRender })[role]()
