// With ?record in the address, the player records its input. The file can be replayed exactly: see lab/.
// The PSP's date is fixed and its Memory Stick starts empty, because games depend on both.
export function createRecorder(button, seconds) {
  const events = []
  const clock = Math.floor(Date.now() / 1000)
  let program = ''
  button.hidden = false
  button.onclick = () => {
    const replay = { program, clock, seconds: seconds(), events: events.map((event) => event.join(':')).join() }
    const link = document.createElement('a')
    link.href = URL.createObjectURL(new Blob([JSON.stringify(replay, null, 1)], { type: 'application/json' }))
    link.download = `${program.replace(/\.[^.]*$/, '')}.replay.json`
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 60000)
  }
  return {
    lab: { record: 1, clock }, // Settings from host/lab.h
    open: (name) => (program = name),
    add: (event) => events.push(event),
  }
}
