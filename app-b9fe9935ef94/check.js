// Looks at the first bytes of a file before the emulator gets it, so that a wrong file costs no reload.
const text = (bytes, at, length) => String.fromCharCode(...bytes.subarray(at, at + length))
const megabytes = (bytes) => `${Math.floor(bytes / 1048576)} MB`

// Throws an Error the player can understand, or returns a warning, or ''.
export async function checkFile(file) {
  if (!file.size) throw Error('This file is empty.')
  let bytes
  try {
    bytes = new Uint8Array(await file.slice(0, 0x8800).arrayBuffer())
  } catch {
    throw Error('This file cannot be read. It may be a folder, or it may have been moved.')
  }
  const view = new DataView(bytes.buffer)
  const start = text(bytes, 0, 8)

  if (start.startsWith('PK')) throw Error('This is a ZIP file. Unpack it and open the game inside.')
  if (start.startsWith('Rar!') || start.startsWith('7z')) throw Error('This is an archive. Unpack it and open the game inside.')
  if (start === 'MComprHD' || start === 'PPSSPPGE' || start.startsWith('CISO') || start.startsWith('~PSP') || start.startsWith('\x7fELF')) return ''

  if (start.startsWith('\0PBP')) {
    const last = bytes.length >= 40 ? view.getUint32(36, true) : Infinity
    return last > file.size ? 'This program looks incomplete. It may not work.' : ''
  }
  if (text(bytes, 0x8001, 5) === 'CD001') {
    const system = text(bytes, 0x8008, 32).trim()
    // Homebrew discs carry all kinds of names here, so the emulator decides about those.
    if (system === 'PLAYSTATION' || system.startsWith('PS3')) throw Error('This is a disc for another PlayStation. Only PSP games can be played.')
    const size = view.getUint32(0x8050, true) * 2048
    return size > file.size
      ? `This disc image looks incomplete: it has ${megabytes(file.size)} of ${megabytes(size)}. The game may not work.`
      : ''
  }
  throw Error('This is not a PSP game. The player opens ISO, CSO, CHD, PBP, ELF and PRX files.')
}
