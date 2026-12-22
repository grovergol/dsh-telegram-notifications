/** Drop byte-identical copies of one artifact from a delivery batch. */
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'

/**
 * Hash one file with SHA-256.
 * @param filePath - absolute path.
 * @returns the hex digest.
 */
function hashFile(filePath) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    const stream = createReadStream(filePath)
    stream.on('error', reject)
    stream.on('data', chunk => hash.update(chunk))
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}

/**
 * Read a hash once per path.
 * @param file - candidate file.
 * @param cache - path to digest cache.
 * @returns the digest, or undefined when the file cannot be read.
 */
async function hashOf(file, cache) {
  if (cache.has(file.path)) return cache.get(file.path)
  let digest
  try {
    digest = await hashFile(file.path)
  } catch {
    digest = undefined
  }
  cache.set(file.path, digest)
  return digest
}

/**
 * Remove files whose bytes duplicate an earlier file in the same batch.
 *
 * Build tools copy one artifact to several output directories (Flutter writes
 * `build/app/outputs/apk/release/app-release.apk` and
 * `build/app/outputs/flutter-apk/app-release.apk`), which would otherwise be
 * uploaded once per copy. Only same-named, same-sized candidates are hashed, so
 * ordinary turns do no extra reads.
 * @param files - candidates in delivery order.
 * @param log - optional logger for the skip notice.
 * @returns candidates without content duplicates.
 */
export async function dropContentDuplicates(files, log) {
  const seenByKey = new Map()
  const digests = new Map()
  const kept = []
  for (const file of files) {
    const key = `${file.name}\u0000${file.size}`
    const earlier = seenByKey.get(key)
    if (earlier === undefined) {
      seenByKey.set(key, [file])
      kept.push(file)
      continue
    }
    const digest = await hashOf(file, digests)
    let duplicateOf
    if (digest !== undefined) {
      for (const candidate of earlier) {
        if (await hashOf(candidate, digests) === digest) {
          duplicateOf = candidate
          break
        }
      }
    }
    if (duplicateOf === undefined) {
      earlier.push(file)
      kept.push(file)
      continue
    }
    log?.info?.(`skipped ${file.path}: identical to ${duplicateOf.path}`)
  }
  return kept
}
