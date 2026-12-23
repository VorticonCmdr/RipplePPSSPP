// The real core on a disk that is too full for a save state.
import '/core.js'

const write = FileSystemWritableFileStream.prototype.write
FileSystemWritableFileStream.prototype.write = function (bytes) {
  if (bytes.length > 10000) return Promise.reject(new DOMException('No space', 'QuotaExceededError'))
  return write.call(this, bytes)
}
