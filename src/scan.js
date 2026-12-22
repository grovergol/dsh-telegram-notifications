/** Bounded workspace scan for files a turn produced. */
import { promises as fsp } from 'node:fs'
import path from 'node:path'
import { SKIP_DIRECTORIES, extensionOf, isSensitiveName } from './config.js'

/** One file selected for upload. */
/**
 * @typedef {object} ScanFile
 * @property {string} path - absolute path.
 * @property {string} name - bare file name.
 * @property {number} size - byte size.
 * @property {number} mtimeMs - modification time.
 */

/**
 * @typedef {object} ScanOptions
 * @property {string} root - directory walked.
 * @property {number} sinceMs - earliest accepted modification time.
 * @property {number} untilMs - latest accepted modification time.
 * @property {readonly string[]} fileTypes - allowed extensions, or `['*']`.
 * @property {number} maxFileBytes - largest accepted file.
 * @property {number} maxDepth - deepest subdirectory walked.
 * @property {number} maxScannedEntries - directory entries examined before stopping.
 * @property {number} maxResults - files retained before stopping.
 * @property {readonly string[]} excludeDirectories - extra directory names to skip.
 * @property {boolean} allowSensitive - whether secret-looking names may be listed.
 */

/**
 * Walk a workspace breadth-first and collect recently modified files.
 * The walk is bounded in entries, depth, and results so a huge workspace
 * cannot stall the Host.
 * @param options - scan bounds and filters.
 * @returns retained files sorted newest first, the truncation flag, and the entry count.
 */
export async function findTurnFiles(options) {
  const {
    root,
    sinceMs,
    untilMs,
    fileTypes,
    maxFileBytes,
    maxDepth,
    maxScannedEntries,
    maxResults,
    excludeDirectories = [],
    allowSensitive = false,
  } = options
  const allowAll = fileTypes.includes('*')
  const allowed = new Set(fileTypes.filter(entry => entry !== '*'))
  const extraSkipped = new Set(excludeDirectories)
  const files = []
  let scanned = 0
  let truncated = false
  const pending = [{ directory: root, depth: 0 }]

  while (pending.length > 0) {
    if (scanned >= maxScannedEntries || files.length >= maxResults) {
      truncated = true
      break
    }
    const current = pending.shift()
    let entries
    try {
      entries = await fsp.readdir(current.directory, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (scanned >= maxScannedEntries || files.length >= maxResults) {
        truncated = true
        break
      }
      scanned += 1
      const name = entry.name
      const absolute = path.join(current.directory, name)
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) {
        if (current.depth >= maxDepth) continue
        if (SKIP_DIRECTORIES.has(name) || extraSkipped.has(name)) continue
        pending.push({ directory: absolute, depth: current.depth + 1 })
        continue
      }
      if (!entry.isFile()) continue
      if (!allowSensitive && isSensitiveName(name)) continue
      if (!allowAll && !allowed.has(extensionOf(name))) continue
      let stat
      try {
        stat = await fsp.stat(absolute)
      } catch {
        continue
      }
      if (!stat.isFile()) continue
      if (stat.size <= 0 || stat.size > maxFileBytes) continue
      if (stat.mtimeMs < sinceMs || stat.mtimeMs > untilMs) continue
      files.push({ path: absolute, name, size: stat.size, mtimeMs: stat.mtimeMs })
    }
  }

  files.sort((left, right) => right.mtimeMs - left.mtimeMs || left.path.localeCompare(right.path))
  return { files, truncated, scanned }
}
