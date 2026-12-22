/** Split files that exceed the Bot API upload limit into numbered parts. */
import { promises as fsp } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** Above this many parts a file is refused instead of flooded into the chat. */
export const MAX_PARTS = 40

/**
 * Split one file into ordered parts inside a private temporary directory.
 * Part names sort lexicographically, so `cat NAME.part* > NAME` rebuilds the
 * original on any POSIX shell.
 * @param file - the original file.
 * @param partBytes - maximum bytes per part.
 * @returns the created parts; the caller owns their cleanup.
 */
export async function splitFile(file, partBytes) {
  const total = file.size
  const partSize = Math.max(1, Math.floor(partBytes))
  const count = Math.ceil(total / partSize)
  if (count > MAX_PARTS) {
    throw new Error(`would need ${count} parts, above the ${MAX_PARTS}-part limit; raise splitPartBytes or use a local Bot API server`)
  }
  const directory = await fsp.mkdtemp(path.join(os.tmpdir(), 'dsh-telegram-split-'))
  const width = String(count).length
  const parts = []
  let handle
  try {
    handle = await fsp.open(file.path, 'r')
    for (let index = 0; index < count; index += 1) {
      const start = index * partSize
      const length = Math.min(partSize, total - start)
      const buffer = Buffer.allocUnsafe(length)
      let read = 0
      while (read < length) {
        const result = await handle.read(buffer, read, length - read, start + read)
        if (result.bytesRead <= 0) break
        read += result.bytesRead
      }
      const suffix = String(index + 1).padStart(width, '0')
      const partPath = path.join(directory, `${file.name}.part${suffix}`)
      await fsp.writeFile(partPath, buffer.subarray(0, read))
      parts.push({
        path: partPath,
        name: `${file.name}.part${suffix}`,
        size: read,
        index: index + 1,
        count,
      })
    }
  } finally {
    await handle?.close()
  }
  return parts
}

/**
 * Remove a split's temporary directory.
 * @param parts - parts produced by {@link splitFile}.
 */
export async function discardParts(parts) {
  if (!Array.isArray(parts) || parts.length === 0) return
  const directory = path.dirname(parts[0].path)
  await fsp.rm(directory, { recursive: true, force: true })
}
