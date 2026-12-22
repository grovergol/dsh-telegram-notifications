/**
 * The plugin's own copy of the delivery target.
 *
 * The chat id used to live only in the profile patch, where installing or
 * removing unrelated plugins can rewrite the file and drop the row. Keeping it
 * in this plugin's own state directory makes the target survive that churn; the
 * secret token stays in the credential store, where it belongs.
 */
import { promises as fsp } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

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
 * Build the target store.
 * @param options - logger.
 * @returns read and write access plus the file path.
 */
export function createTargetStore(options) {
  const { log } = options
  const directory = stateDirectory()
  const file = path.join(directory, 'target.json')
  let cache

  /**
   * Read the stored target once.
   * @returns the stored values.
   */
  async function read() {
    if (cache !== undefined) return cache
    cache = { chatId: '' }
    try {
      const parsed = JSON.parse(await fsp.readFile(file, 'utf8'))
      if (typeof parsed?.chatId === 'string') cache.chatId = parsed.chatId
    } catch (error) {
      if (error?.code !== 'ENOENT') log.warn(`could not read ${file}: ${error instanceof Error ? error.message : String(error)}`)
    }
    return cache
  }

  /**
   * Merge and persist the target.
   * @param patch - values to store.
   * @returns the stored values.
   */
  async function write(patch) {
    const current = await read()
    const next = { ...current, ...(patch ?? {}) }
    cache = next
    await fsp.mkdir(directory, { recursive: true })
    const temporary = `${file}.${process.pid}.tmp`
    await fsp.writeFile(temporary, `${JSON.stringify({ version: 1, ...next }, null, 2)}\n`, 'utf8')
    await fsp.rename(temporary, file)
    return next
  }

  return { read, write, file }
}
