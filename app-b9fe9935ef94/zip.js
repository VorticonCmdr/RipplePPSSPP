// Just enough ZIP to export and import saves.
const table = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let i = 0; i < 8; i++) n = n & 1 ? (n >>> 1) ^ 0xedb88320 : n >>> 1
  return n
})

export function crc32(bytes) {
  let crc = -1
  for (let i = 0; i < bytes.length; i++) crc = (crc >>> 8) ^ table[(crc ^ bytes[i]) & 255]
  return ~crc >>> 0
}

// ZIP keeps local time in steps of two seconds.
function dosTime(ms) {
  const date = new Date(Math.max(ms, new Date(1980, 0, 1).getTime()))
  return (
    (((date.getFullYear() - 1980) << 25) | ((date.getMonth() + 1) << 21) | (date.getDate() << 16) |
      (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1)) >>> 0
  )
}

// entries: { path, bytes, time }, stored without compression: save states are compressed already.
export function makeZip(entries) {
  const parts = []
  const directory = []
  let offset = 0
  for (const { path, bytes, time } of entries) {
    const name = new TextEncoder().encode(path)
    // Both headers share the 26 bytes from "version needed" to "extra length".
    const common = new DataView(new ArrayBuffer(26))
    common.setUint16(0, 20, true)
    common.setUint16(2, 0x800, true) // Names are UTF-8.
    common.setUint32(6, dosTime(time), true)
    common.setUint32(10, crc32(bytes), true)
    common.setUint32(14, bytes.length, true)
    common.setUint32(18, bytes.length, true)
    common.setUint16(22, name.length, true)
    parts.push(Uint8Array.of(0x50, 0x4b, 3, 4), common, name, bytes)
    const tail = new DataView(new ArrayBuffer(14))
    tail.setUint32(10, offset, true)
    directory.push(Uint8Array.of(0x50, 0x4b, 1, 2, 20, 0), common, tail, name)
    offset += 30 + name.length + bytes.length
  }
  const size = directory.reduce((sum, part) => sum + part.byteLength, 0)
  const end = new DataView(new ArrayBuffer(22))
  end.setUint32(0, 0x06054b50, true)
  end.setUint16(8, entries.length, true)
  end.setUint16(10, entries.length, true)
  end.setUint32(12, size, true)
  end.setUint32(16, offset, true)
  return new Blob([...parts, ...directory, end], { type: 'application/zip' })
}

// Returns { path, size, read() } for every file. read() checks the content.
export async function readZip(blob) {
  const tail = new DataView(await blob.slice(-65557).arrayBuffer())
  let at = tail.byteLength - 22
  while (at >= 0 && tail.getUint32(at, true) !== 0x06054b50) at--
  if (at < 0) throw Error('This is not a ZIP file, or it is damaged.')
  const count = tail.getUint16(at + 10, true)
  const size = tail.getUint32(at + 12, true)
  const start = tail.getUint32(at + 16, true)
  if (count === 0xffff || start === 0xffffffff) throw Error('This ZIP file is too large.')
  const directory = new DataView(await blob.slice(start, start + size).arrayBuffer())
  const entries = []
  for (let i = 0, p = 0; i < count; i++) {
    if (p + 46 > directory.byteLength || directory.getUint32(p, true) !== 0x02014b50)
      throw Error('This ZIP file is damaged.')
    const flags = directory.getUint16(p + 8, true)
    const method = directory.getUint16(p + 10, true)
    const crc = directory.getUint32(p + 16, true)
    const packed = directory.getUint32(p + 20, true)
    const unpacked = directory.getUint32(p + 24, true)
    const nameLength = directory.getUint16(p + 28, true)
    const offset = directory.getUint32(p + 42, true)
    const path = new TextDecoder().decode(new Uint8Array(directory.buffer, p + 46, nameLength)).replaceAll('\\', '/')
    p += 46 + nameLength + directory.getUint16(p + 30, true) + directory.getUint16(p + 32, true)
    if (path.endsWith('/')) continue
    entries.push({
      path,
      size: unpacked,
      async read() {
        if (flags & 1) throw Error(`${path} is encrypted.`)
        if (method !== 0 && method !== 8) throw Error(`${path} uses an unknown compression.`)
        const header = new DataView(await blob.slice(offset, offset + 30).arrayBuffer())
        const from = offset + 30 + header.getUint16(26, true) + header.getUint16(28, true)
        const data = blob.slice(from, from + packed)
        const stream = method ? data.stream().pipeThrough(new DecompressionStream('deflate-raw')) : data.stream()
        const bytes = new Uint8Array(unpacked)
        let filled = 0
        try {
          for await (const chunk of stream) {
            bytes.set(chunk, filled) // Throws if there is more than announced.
            filled += chunk.length
          }
        } catch {
          filled = -1
        }
        if (filled !== unpacked || crc32(bytes) !== crc) throw Error(`${path} is damaged.`)
        return bytes
      },
    })
  }
  return entries
}
