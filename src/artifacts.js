/**
 * Per-chat record of the files each round produced.
 *
 * `Send now` used to scan the workspace, which is shared by every chat in this
 * profile and therefore picked up other chats' artifacts. The harness already
 * attributes files to a turn through `workspace/changes`, so this store keeps
 * that attribution and `Send now` only ever offers a chat its own files.
 */
import { promises as fsp } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** Paths remembered per chat; older entries fall off the end. */
const PER_CHAT_LIMIT = 200

const VERSION = 1

/**
 * Absolute directory holding this plugin's own state.
 * @returns the state directory path.
 */
function stateDirectory() {
  const home = typeof process.env.DSH_HOME === 'string' && process.env.DSH_HOME.trim().length > 0
    ? process.env.DSH_HOME.trim()
    : path.join(os.homedir(), '.dsh')
  return path.join(home, 'telegram-files')
}

/**
 * Build the artifact store.
 * @param options - logger.
 * @returns record, list, and seeding helpers.
 */
export function createArtifactStore(options) {
  const { log } = options
  const directory = stateDirectory()
  const file = path.join(directory, 'artifacts.json')
  /** @type {Map<string, string[]>} */
  let chats
  let pending = Promise.resolve()

  /**
   * Load the document once.
   * @returns the chat map.
   */
  async function load() {
    if (chats !== undefined) return chats
    chats = new Map()
    try {
      const parsed = JSON.parse(await fsp.readFile(file, 'utf8'))
      const stored = parsed?.chats
      if (stored !== null && typeof stored === 'object') {
        for (const [key, list] of Object.entries(stored)) {
          if (Array.isArray(list)) chats.set(key, list.filter(entry => typeof entry === 'string'))
        }
      }
    } catch (error) {
      if (error?.code !== 'ENOENT') log.warn(`could not read ${file}: ${error instanceof Error ? error.message : String(error)}`)
    }
    return chats
  }

  /**
   * Write the document atomically.
   * @param map - the chat map.
   */
  async function persist(map) {
    await fsp.mkdir(directory, { recursive: true })
    const chatsObject = {}
    for (const [key, list] of map) chatsObject[key] = list
    const temporary = `${file}.${process.pid}.tmp`
    await fsp.writeFile(temporary, `${JSON.stringify({ version: VERSION, chats: chatsObject }, null, 2)}\n`, 'utf8')
    await fsp.rename(temporary, file)
  }

  /**
   * Remember that one chat produced these files.
   * @param sessionId - the chat.
   * @param absolutePaths - files the chat produced.
   */
  async function record(sessionId, absolutePaths) {
    if (typeof sessionId !== 'string' || sessionId.length === 0) return
    const known = Array.isArray(absolutePaths) ? absolutePaths.filter(entry => typeof entry === 'string' && entry.length > 0) : []
    if (known.length === 0) return
    const map = await load()
    const existing = map.get(sessionId) ?? []
    const merged = [...new Set([...known, ...existing])].slice(0, PER_CHAT_LIMIT)
    if (merged.length === existing.length && merged.every((entry, index) => entry === existing[index])) return
    map.set(sessionId, merged)
    pending = pending.then(() => persist(map)).catch(error => {
      log.warn(`could not save the artifact index: ${error instanceof Error ? error.message : String(error)}`)
    })
    await pending
  }

  /**
   * Files recorded for one chat, newest first.
   * @param sessionId - the chat.
   * @returns absolute paths.
   */
  async function list(sessionId) {
    const map = await load()
    return map.get(sessionId) ?? []
  }

  return { record, list, file }
}
