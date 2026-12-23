// Reads a disc image in large pieces. Chrome needs several milliseconds for any read of a picked file,
// however short, and games make hundreds of short reads that lie close together.
const pieceSize = 1 << 20
const maxPieces = 32

// readNow(start, end) returns a Uint8Array at once. readLater(start, end) returns a promise for one.
export class Disc {
  constructor(size, readNow, readLater) {
    Object.assign(this, { size, readNow, readLater })
    this.pieces = new Map() // In order of use, oldest first
    this.coming = new Set()
    this.waits = 0
    this.loaded = 0 // Bytes read from the file, including pieces read again
  }

  range(index) {
    return [index * pieceSize, Math.min((index + 1) * pieceSize, this.size)]
  }

  keep(index, piece) {
    if (!this.pieces.has(index)) this.loaded += piece.length
    this.pieces.delete(index)
    this.pieces.set(index, piece)
    if (this.pieces.size > maxPieces) this.pieces.delete(this.pieces.keys().next().value)
    return piece
  }

  piece(index) {
    let piece = this.pieces.get(index)
    if (!piece) {
      this.waits++
      piece = this.readNow(...this.range(index))
    }
    return this.keep(index, piece)
  }

  // Games mostly read onwards, so have the next piece ready.
  prepare(index) {
    if (index * pieceSize >= this.size || this.pieces.has(index) || this.coming.has(index)) return
    this.coming.add(index)
    this.readLater(...this.range(index)).then(
      (piece) => this.pieces.has(index) || this.keep(index, piece),
      () => {}, // The game will ask again and then see the error.
    ).finally(() => this.coming.delete(index))
  }

  // Copies up to `length` bytes from `position` into target at offset, and returns how many.
  read(target, offset, length, position) {
    const end = Math.min(position + length, this.size)
    let at = position
    while (at < end) {
      const index = Math.floor(at / pieceSize)
      const from = at - index * pieceSize
      const count = Math.min(pieceSize - from, end - at)
      target.set(this.piece(index).subarray(from, from + count), offset + at - position)
      at += count
      this.prepare(index + 1)
    }
    return Math.max(0, end - position)
  }
}

export function openDisc(file) {
  const reader = new FileReaderSync()
  return new Disc(
    file.size,
    (start, end) => new Uint8Array(reader.readAsArrayBuffer(file.slice(start, end))),
    async (start, end) => new Uint8Array(await file.slice(start, end).arrayBuffer()),
  )
}
