/** Per-session Telegram preferences, persisted beside the harness home. */
import { promises as fsp } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { normalizeSummaryFlag } from './config.js'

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
 * Coerce any stored value into complete settings.
 * @param value - stored or client-provided settings.
 * @param defaults - fallbacks for absent fields.
 * @returns normalized settings.
 */
export function normalizeSettings(value, defaults) {
  const source = value !== null && typeof value === 'object' ? value : {}
  return {
    notifications: typeof source.notifications === 'boolean' ? source.notifications : defaults.notifications,
    // Older stores recorded `off`/`short`/`long`; any mode other than off is a yes.
    summary: typeof source.summary === 'boolean'
      ? source.summary
      : normalizeSummaryFlag(source.summary, defaults.summary),
    apk: typeof source.apk === 'boolean' ? source.apk : defaults.apk,
    images: typeof source.images === 'boolean' ? source.images : defaults.images,
  }
}

/**
 * Whether any channel is enabled for these settings.
 * @param settings - normalized settings.
 * @returns whether this Session reports anything at all.
 */
export function hasDelivery(settings) {
  return settings.notifications && (settings.summary || settings.apk || settings.images)
}

/**
 * Build the settings store. One JSON document holds every Session's choice, so
 * a new Session inherits the configured defaults and anything the user changed
 * survives restarts.
 * @param options - effective configuration and logger.
 * @returns read/write access plus the state file path.
 */
export function createSettingsStore(options) {
  const { config, log } = options
  const directory = stateDirectory()
  const file = path.join(directory, 'sessions.json')
  const defaults = {
    notifications: config.defaultNotifications,
    summary: config.defaultSummary,
    apk: config.defaultApk,
    images: config.defaultImages,
  }
  let sessions
  let pending = Promise.resolve()

  /**
   * Load the document once.
   * @returns the session map.
   */
  async function load() {
    if (sessions !== undefined) return sessions
    sessions = {}
    try {
      const text = await fsp.readFile(file, 'utf8')
      const parsed = JSON.parse(text)
      const stored = parsed?.sessions
      if (stored !== null && typeof stored === 'object') {
        for (const [key, value] of Object.entries(stored)) {
          if (value !== null && typeof value === 'object') sessions[key] = value
        }
      }
    } catch (error) {
      if (error?.code !== 'ENOENT') log.warn(`could not read ${file}: ${error instanceof Error ? error.message : String(error)}`)
    }
    return sessions
  }

  /**
   * Write the whole document atomically.
   * @param all - the session map.
   */
  async function persist(all) {
    await fsp.mkdir(directory, { recursive: true })
    const temporary = `${file}.${process.pid}.tmp`
    await fsp.writeFile(temporary, `${JSON.stringify({ version: VERSION, sessions: all }, null, 2)}\n`, 'utf8')
    await fsp.rename(temporary, file)
  }

  /**
   * Effective settings for one Session.
   * @param sessionId - the Session id.
   * @returns normalized settings.
   */
  async function read(sessionId) {
    const all = await load()
    return normalizeSettings(all[sessionId], defaults)
  }

  /**
   * Merge and persist one Session's settings.
   * @param sessionId - the Session id.
   * @param patch - partial settings to apply.
   * @returns the stored settings.
   */
  async function write(sessionId, patch) {
    const all = await load()
    const next = normalizeSettings({ ...all[sessionId], ...(patch ?? {}) }, defaults)
    all[sessionId] = next
    pending = pending.then(() => persist(all)).catch(error => {
      log.warn(`could not save settings: ${error instanceof Error ? error.message : String(error)}`)
    })
    await pending
    return next
  }

  return { read, write, defaults, file }
}
