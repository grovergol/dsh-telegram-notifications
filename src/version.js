/**
 * Best-effort app version for one build output.
 *
 * An APK is binary, and parsing its manifest would need a full AXML reader, so
 * the version is taken from what surrounds the file: the version in its own
 * name, or the project manifest in the directory above it.
 */
import { promises as fsp } from 'node:fs'
import path from 'node:path'
import { extensionOf } from './config.js'

/** Manifest files checked, nearest first. */
const MANIFESTS = [
  'pubspec.yaml',
  path.join('app', 'build.gradle.kts'),
  path.join('app', 'build.gradle'),
  'build.gradle.kts',
  'build.gradle',
  'package.json',
  path.join('app', 'src', 'main', 'AndroidManifest.xml'),
  path.join('src', 'main', 'AndroidManifest.xml'),
]

/** How many directories above the build output are inspected. */
const MAX_DEPTH = 5

/**
 * A dotted version embedded in a file name.
 * @param name - bare file name.
 * @returns the version, or undefined.
 */
function versionFromName(name) {
  const match = /(?:^|[^0-9])(\d+\.\d+(?:\.\d+)?)(?:[^0-9]|$)/.exec(name)
  return match === null ? undefined : match[1]
}

/**
 * Read a version from one manifest file.
 * @param file - absolute manifest path.
 * @returns the version, or undefined.
 */
async function versionFromManifest(file) {
  let text
  try {
    text = await fsp.readFile(file, 'utf8')
  } catch {
    return undefined
  }
  const base = path.basename(file)
  if (base === 'package.json') {
    try {
      const parsed = JSON.parse(text)
      return typeof parsed?.version === 'string' && parsed.version.trim().length > 0
        ? parsed.version.trim()
        : undefined
    } catch {
      return undefined
    }
  }
  if (base === 'pubspec.yaml') {
    const match = /^version:\s*['"]?([^\s'"+]+)/m.exec(text)
    return match === null ? undefined : match[1]
  }
  if (base === 'AndroidManifest.xml') {
    const match = /android:versionName\s*=\s*["']([^"']+)["']/.exec(text)
    return match === null ? undefined : match[1]
  }
  const match = /versionName\s*=?\s*["']([^"']+)["']/.exec(text)
  return match === null ? undefined : match[1]
}

/**
 * Resolve the version of a build output.
 * @param filePath - absolute path of the app file.
 * @param root - the chat's workspace directory, the highest level inspected.
 * @returns the version, or undefined when nothing nearby declares one.
 */
export async function resolveAppVersion(filePath, root) {
  const fromName = versionFromName(path.basename(filePath))
  if (fromName !== undefined) return fromName
  const boundary = path.resolve(root)
  let directory = path.dirname(path.resolve(filePath))
  for (let depth = 0; depth < MAX_DEPTH; depth += 1) {
    for (const manifest of MANIFESTS) {
      const version = await versionFromManifest(path.join(directory, manifest))
      if (version !== undefined) return version
    }
    if (directory === boundary) break
    const parent = path.dirname(directory)
    if (parent === directory) break
    directory = parent
  }
  return undefined
}

/**
 * Extensions whose files carry an app version.
 * @param extension - lower-case extension.
 * @returns whether the file is an installable app.
 */
export function isAppFile(extension) {
  return extension === 'apk' || extension === 'aab' || extension === 'xapk' || extension === 'apks'
}

/**
 * Attach each app's version so its own message names what is inside it.
 * @param files - files about to be sent.
 * @param root - the chat's workspace directory.
 * @returns the same files, annotated where a version was found.
 */
export async function annotateVersions(files, root) {
  for (const file of files) {
    if (!isAppFile(extensionOf(file.name))) continue
    try {
      const version = await resolveAppVersion(file.path, root)
      if (version !== undefined) file.version = version
    } catch {
      // A version is a nicety; never block delivery on it.
    }
  }
  return files
}
