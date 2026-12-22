/** Configuration defaults and normalization for the Telegram files bundle. */
import { MAX_PARTS } from './split.js'

/** Uploaded by default: installable Android build outputs. */
export const DEFAULT_FILE_TYPES = ['apk', 'aab', 'xapk']

/** Directories never walked: version control, package caches, tool caches. */
export const SKIP_DIRECTORIES = new Set([
  '.git',
  '.hg',
  '.svn',
  '.idea',
  '.vscode',
  'node_modules',
  '.gradle',
  '.dart_tool',
  '.venv',
  'venv',
  '__pycache__',
  '.mypy_cache',
  '.pytest_cache',
  '.tox',
  '.cache',
  '.next',
  '.nuxt',
  '.turbo',
  '.terraform',
  'Pods',
])

/** Names whose contents must never leave the machine by accident. */
const SENSITIVE_NAME_PATTERNS = [
  /^\.env(\..+)?$/i,
  /^\.credentials(\..+)?$/i,
  /^\.npmrc$/i,
  /^\.netrc$/i,
  /^id_(rsa|ed25519|ecdsa|dsa)(\.pub)?$/i,
  /\.(pem|key|p12|pfx|jks|keystore)$/i,
  /^secrets?\.[a-z0-9]+$/i,
]

/** Maximum Telegram Bot API upload size for one document. */
export const TELEGRAM_MAX_UPLOAD_BYTES = 50_000_000

/** Chat caption limit enforced by the Bot API. */
export const CAPTION_LIMIT = 1024

/**
 * Whether a file name looks like a secret store.
 * @param name - the bare file name.
 * @returns whether the name must be skipped unless explicitly allowed.
 */
export function isSensitiveName(name) {
  return SENSITIVE_NAME_PATTERNS.some(pattern => pattern.test(name))
}

/**
 * Lower-case extension of a file name, without the dot.
 * @param name - the bare file name.
 * @returns the extension, or an empty string when there is none.
 */
export function extensionOf(name) {
  const index = name.lastIndexOf('.')
  return index <= 0 ? '' : name.slice(index + 1).toLowerCase()
}

/**
 * Normalize the configured extension list.
 * @param value - string, comma-separated string, array, or undefined.
 * @returns extensions without dots; `['*']` means every type.
 */
export function normalizeFileTypes(value) {
  if (value === undefined) return [...DEFAULT_FILE_TYPES]
  const list = Array.isArray(value)
    ? value
    : typeof value === 'string' ? value.split(/[,\s]+/) : []
  const out = []
  for (const item of list) {
    if (typeof item !== 'string') continue
    const trimmed = item.trim().toLowerCase()
    if (trimmed.length === 0) continue
    if (trimmed === '*' || trimmed === 'all' || trimmed === 'any') return ['*']
    const ext = trimmed.replace(/^\*+/, '').replace(/^\.+/, '')
    if (ext.length === 0) continue
    if (!out.includes(ext)) out.push(ext)
  }
  return out
}

/**
 * Coerce a configured value to a positive integer.
 * @param value - candidate value.
 * @param fallback - value used when the candidate is unusable.
 * @returns a positive integer.
 */function positiveInteger(value, fallback) {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 1) return Math.floor(value)
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number(value)
    if (Number.isFinite(parsed) && parsed >= 1) return Math.floor(parsed)
  }
  return fallback
}

/**
 * Coerce a configured summary switch.
 * @param value - boolean, or one of the legacy mode strings.
 * @param legacySendSummary - the older boolean flag.
 * @returns whether a summary is sent.
 */
export function normalizeSummaryFlag(value, legacySendSummary) {
  if (typeof value === 'boolean') return value
  if (typeof value === 'string') {
    return !['off', 'none', 'false', '0', ''].includes(value.trim().toLowerCase())
  }
  if (typeof legacySendSummary === 'boolean') return legacySendSummary
  return false
}

/**
 * Coerce a configured value to a string list.
 * @param value - array or comma-separated string.
 * @returns trimmed, non-empty strings.
 */
function stringList(value) {
  if (Array.isArray(value)) {
    return value.filter(item => typeof item === 'string' && item.trim().length > 0).map(item => item.trim())
  }
  if (typeof value === 'string') {
    return value.split(/[,\n]+/).map(item => item.trim()).filter(item => item.length > 0)
  }
  return []
}

/**
 * Coerce a configured chat id to a trimmed string.
 * @param value - string or number.
 * @returns the chat id, or an empty string when unset.
 */
function chatIdOf(value) {
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' && Number.isFinite(value)) return String(Math.trunc(value))
  return ''
}

/**
 * Build the effective configuration from a loader row.
 * @param raw - the row's `config` mapping, possibly absent or malformed.
 * @returns the complete configuration with defaults applied.
 */
export function normalizeConfig(raw) {
  const source = raw !== null && typeof raw === 'object' ? raw : {}
  const workspaces = stringList(source.workspaces)
  const splitOversizeFiles = source.splitOversizeFiles !== false
  const splitPartBytes = Math.min(positiveInteger(source.splitPartBytes, 45_000_000), TELEGRAM_MAX_UPLOAD_BYTES)
  const maxFileBytes = Math.min(positiveInteger(source.maxFileBytes, 49_000_000), TELEGRAM_MAX_UPLOAD_BYTES)
  return {
    enabled: source.enabled !== false,
    chatId: chatIdOf(source.chatId),
    tokenEnv: typeof source.tokenEnv === 'string' && source.tokenEnv.trim().length > 0
      ? source.tokenEnv.trim()
      : 'TELEGRAM_BOT_TOKEN',
    fileTypes: normalizeFileTypes(source.fileTypes),
    onlyCompleted: source.onlyCompleted !== false,
    includeSubagents: source.includeSubagents === true,
    allowSensitive: source.allowSensitive === true,
    sendSummary: source.sendSummary !== false,
    defaultNotifications: source.defaultNotifications === true,
    defaultSummary: normalizeSummaryFlag(source.defaultSummary, source.sendSummary),
    defaultApk: source.defaultApk === true,
    defaultImages: source.defaultImages === true,
    maxImages: positiveInteger(source.maxImages, 6),
    dryRun: source.dryRun === true,
    apiBase: typeof source.apiBase === 'string' && source.apiBase.trim().length > 0
      ? source.apiBase.trim()
      : 'https://api.telegram.org',
    splitOversizeFiles,
    splitPartBytes,
    maxFiles: positiveInteger(source.maxFiles, 10),
    maxFileBytes,
    maxDepth: positiveInteger(source.maxDepth, 14),
    maxScannedEntries: positiveInteger(source.maxScannedEntries, 60_000),
    // The workspace scan must still surface a file that will be split.
    maxScannedFileBytes: splitOversizeFiles
      ? Math.min(splitPartBytes * MAX_PARTS, 2_000_000_000)
      : maxFileBytes,
    fallbackWindowMs: positiveInteger(source.fallbackWindowMs, 30 * 60_000),
    workspaces,
    excludeDirectories: stringList(source.excludeDirectories),
    messageThreadId: positiveInteger(source.messageThreadId, 0),
  }
}
