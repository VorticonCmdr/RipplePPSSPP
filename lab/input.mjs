// Input for exact runs. Native PPSSPP takes presses, SECONDS:BUTTONS:DURATION,... The browser host takes
// events, SECONDS:BUTTONS:X:Y,... which can also hold the analog stick.
import { readFile } from 'node:fs/promises'

// 2026-12-23. Games use the date for random numbers, so every run gets the same one.
export const clock = 1798018985

export const readPresses = async (text) => (text.startsWith('@') ? (await readFile(text.slice(1), 'utf8')).trim() : text)

export function eventsFromPresses(presses) {
  const held = presses.split(',').filter(Boolean).map((item) => {
    const [start, buttons, duration = 0.15] = item.split(':').map(Number)
    return { start, end: start + duration, buttons }
  })
  const times = [...new Set(held.flatMap(({ start, end }) => [start, end]))].sort((a, b) => a - b)
  return times
    .map((time) => {
      // Overlapping presses don't release each other's buttons.
      const buttons = held.reduce((mask, { start, end, buttons }) => (time >= start && time < end ? mask | buttons : mask), 0)
      return `${time}:${buttons}:0:0`
    })
    .join()
}
