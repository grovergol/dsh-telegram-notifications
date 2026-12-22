/** Minimal Telegram Bot API client built on fetch and FormData. */
import { promises as fsp } from 'node:fs'
import path from 'node:path'
import { CAPTION_LIMIT } from './config.js'

/** Default Bot API root; a local Bot API server raises the 50 MB upload limit. */
export const DEFAULT_API_BASE = 'https://api.telegram.org'

/** A Bot API call that did not succeed. */
export class TelegramError extends Error {
  /**
   * @param message - human-readable failure.
   * @param details - HTTP status, retry hint, and the failed method.
   */
  constructor(message, details = {}) {
    super(message)
    this.name = 'TelegramError'
    this.status = details.status
    this.retryAfterMs = details.retryAfterMs
    this.method = details.method
  }
}

/**
 * Resolve the platform fetch implementation.
 * @returns the fetch function.
 */
function requireFetch() {
  if (typeof globalThis.fetch !== 'function') {
    throw new TelegramError('This runtime has no fetch implementation, so Telegram cannot be reached.')
  }
  return globalThis.fetch
}

/**
 * Wait without ignoring cancellation.
 * @param ms - milliseconds to wait.
 * @param signal - optional cancellation.
 * @returns a promise settled after the wait.
 */
export function delay(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error('aborted'))
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener?.('abort', onAbort)
      resolve()
    }, Math.max(0, ms))
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal.reason ?? new Error('aborted'))
    }
    signal?.addEventListener?.('abort', onAbort, { once: true })
  })
}

/**
 * Normalize a configured API root to a scheme and host without a trailing `/bot`.
 * @param value - configured base, such as `http://localhost:8081`.
 * @returns the normalized root.
 */
export function normalizeApiBase(value) {
  const raw = typeof value === 'string' && value.trim().length > 0 ? value.trim() : DEFAULT_API_BASE
  let base = raw.replace(/\/+$/, '')
  if (base.toLowerCase().endsWith('/bot')) base = base.slice(0, -4)
  return base.length > 0 ? base : DEFAULT_API_BASE
}

/**
 * Read a file into a Blob suitable for a multipart upload.
 * @param filePath - absolute path.
 * @returns an octet-stream blob.
 */
async function fileBlob(filePath) {
  const bytes = await fsp.readFile(filePath)
  if (typeof Blob !== 'function') {
    throw new TelegramError('This runtime has no Blob implementation, so files cannot be uploaded.')
  }
  return new Blob([bytes], { type: 'application/octet-stream' })
}

/**
 * Build a Bot API client for one API root.
 * @param options - optional `apiBase`.
 * @returns client methods and the resolved root.
 */
export function createTelegramClient(options = {}) {
  const root = `${normalizeApiBase(options.apiBase)}/bot`

  /**
   * Perform one Bot API request.
   * @param token - bot token.
   * @param method - Bot API method name.
   * @param body - FormData or JSON string.
   * @param headers - extra request headers.
   * @param signal - optional cancellation.
   * @returns the decoded `result` of a successful call.
   */
  async function request(token, method, body, headers, signal) {
    const fetchImpl = requireFetch()
    const response = await fetchImpl(`${root}${token}/${method}`, {
      method: 'POST',
      body,
      headers,
      signal,
    })
    let text = ''
    try {
      text = await response.text()
    } catch {
      text = ''
    }
    let payload
    try {
      payload = text.length > 0 ? JSON.parse(text) : undefined
    } catch {
      payload = undefined
    }
    if (payload && payload.ok === true) return payload.result
    const description = typeof payload?.description === 'string' && payload.description.length > 0
      ? payload.description
      : text.trim().length > 0 ? text.trim().slice(0, 500) : `HTTP ${response.status}`
    const retryAfter = payload?.parameters?.retry_after
    throw new TelegramError(`Telegram ${method} failed: ${description}`, {
      status: response.status,
      retryAfterMs: typeof retryAfter === 'number' ? Math.max(0, retryAfter) * 1000 : undefined,
      method,
    })
  }

  /**
   * Call a JSON Bot API method.
   * @param token - bot token.
   * @param method - Bot API method name.
   * @param payload - JSON body, omitted for methods without parameters.
   * @param signal - optional cancellation.
   * @returns the decoded `result`.
   */
  function callJson(token, method, payload, signal) {
    return request(
      token,
      method,
      payload === undefined ? undefined : JSON.stringify(payload),
      payload === undefined ? undefined : { 'content-type': 'application/json' },
      signal,
    )
  }

  /**
   * Upload one document.
   * @param token - bot token.
   * @param upload - target chat, file path, caption, and thread.
   * @returns the sent message.
   */
  async function uploadDocument(token, upload) {
    const { chatId, filePath, data, fileName, caption, captionHtml = true, threadId, signal } = upload
    if (typeof FormData !== 'function') {
      throw new TelegramError('This runtime has no FormData implementation, so files cannot be uploaded.')
    }
    const blob = data !== undefined && data !== null
      ? new Blob([data], { type: 'application/octet-stream' })
      : await fileBlob(filePath)
    const name = typeof fileName === 'string' && fileName.length > 0
      ? fileName
      : (typeof filePath === 'string' ? path.basename(filePath) : 'file')
    const form = new FormData()
    form.set('chat_id', String(chatId))
    if (threadId !== undefined && threadId > 0) form.set('message_thread_id', String(threadId))
    if (typeof caption === 'string' && caption.length > 0) {
      form.set('caption', caption.slice(0, CAPTION_LIMIT))
      if (captionHtml) form.set('parse_mode', 'HTML')
    }
    form.set('document', blob, name)
    return request(token, 'sendDocument', form, undefined, signal)
  }

  /**
   * Upload one image as a photo, so it renders inline in the chat.
   * @param token - bot token.
   * @param upload - target chat, image source, caption, and thread.
   * @returns the sent message.
   */
  async function uploadPhoto(token, upload) {
    const { chatId, filePath, data, fileName, mediaType, caption, captionHtml = true, threadId, signal } = upload
    if (typeof FormData !== 'function') {
      throw new TelegramError('This runtime has no FormData implementation, so images cannot be uploaded.')
    }
    const blob = data !== undefined && data !== null
      ? new Blob([data], { type: typeof mediaType === 'string' ? mediaType : 'image/png' })
      : await fileBlob(filePath)
    const name = typeof fileName === 'string' && fileName.length > 0
      ? fileName
      : (typeof filePath === 'string' ? path.basename(filePath) : 'image.png')
    const form = new FormData()
    form.set('chat_id', String(chatId))
    if (threadId !== undefined && threadId > 0) form.set('message_thread_id', String(threadId))
    if (typeof caption === 'string' && caption.length > 0) {
      form.set('caption', caption.slice(0, CAPTION_LIMIT))
      if (captionHtml) form.set('parse_mode', 'HTML')
    }
    form.set('photo', blob, name)
    return request(token, 'sendPhoto', form, undefined, signal)
  }

  /**
   * Send a plain-text message.
   * @param token - bot token.
   * @param message - target chat, text, thread, and whether the text is HTML.
   * @returns the sent message.
   */
  function sendMessage(token, message) {
    const { chatId, text, threadId, signal, html = true } = message
    const payload = { chat_id: chatId, text, disable_web_page_preview: true }
    if (html) payload.parse_mode = 'HTML'
    if (threadId !== undefined && threadId > 0) payload.message_thread_id = threadId
    return callJson(token, 'sendMessage', payload, signal)
  }

  /**
   * Send a rich message, whose Markdown renders headings, lists, and tables.
   * @param token - bot token.
   * @param message - target chat, Markdown body, and thread.
   * @returns the sent message.
   */
  function sendRichMessage(token, message) {
    const { chatId, markdown, threadId, signal } = message
    const payload = { chat_id: chatId, rich_message: { markdown } }
    if (threadId !== undefined && threadId > 0) payload.message_thread_id = threadId
    return callJson(token, 'sendRichMessage', payload, signal)
  }

  /**
   * Describe the bot behind a token.
   * @param token - bot token.
   * @returns the bot user.
   */
  function getMe(token) {
    return callJson(token, 'getMe')
  }

  /**
   * Fetch recent updates. A negative offset asks for the latest updates, so
   * this works even after an earlier read consumed the update queue.
   * @param token - bot token.
   * @returns received updates, newest last.
   */
  function getUpdates(token) {
    return callJson(token, 'getUpdates', { offset: -10, limit: 10, timeout: 0 })
  }

  return { apiRoot: root, callJson, uploadDocument, uploadPhoto, sendMessage, sendRichMessage, getMe, getUpdates }
}

/**
 * Retry a Bot API operation for rate limits, server errors, and transport failures.
 * @param operation - the call to perform.
 * @param options - attempt budget and cancellation.
 * @returns the operation's result.
 */
export async function withRetry(operation, options = {}) {
  const attempts = options.attempts ?? 3
  const signal = options.signal
  let lastError
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    if (signal?.aborted) throw signal.reason ?? new Error('aborted')
    try {
      return await operation(attempt)
    } catch (error) {
      lastError = error
      if (error instanceof TelegramError) {
        if (error.status === 429 && attempt < attempts) {
          await delay(Math.min(error.retryAfterMs ?? 1000, 30_000), signal)
          continue
        }
        if (typeof error.status === 'number' && error.status >= 500 && attempt < attempts) {
          await delay(1000 * attempt, signal)
          continue
        }
        if (typeof error.status === 'number' && error.status < 500) throw error
        if (attempt >= attempts) throw error
        await delay(1000 * attempt, signal)
        continue
      }
      if (attempt >= attempts) throw error
      await delay(1000 * attempt, signal)
    }
  }
  throw lastError instanceof Error ? lastError : new TelegramError('Telegram request failed')
}
