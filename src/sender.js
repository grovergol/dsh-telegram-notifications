/** Serialized delivery of text and documents to the configured chat. */
import { resolveToken } from './setup.js'
import { TelegramError, withRetry } from './telegram.js'
import { formatBytes } from './format.js'
import { escapeHtml, stripHtml, toTelegramHtml, SAFE_LIMIT } from './markdown.js'
import { discardParts, splitFile } from './split.js'

/** Raised when delivery is attempted without a configured bot or chat. */
export class NotConfiguredError extends Error {
  /**
   * @param message - what is missing.
   */
  constructor(message) {
    super(message)
    this.name = 'NotConfiguredError'
  }
}

/**
 * Whether Telegram rejected the markup rather than the request.
 * @param error - the failure.
 * @returns whether a plain-text retry can succeed.
 */
function isEntityError(error) {
  return error instanceof TelegramError
    && error.status === 400
    && /entit|tag|parse|unclosed/i.test(error.message)
}

/**
 * Build the delivery service. Every send is serialized so a burst of turns
 * cannot trip Telegram's per-chat rate limit, and files above the configured
 * ceiling are split into ordered parts.
 * @param options - plugin context, effective configuration, logger, and Bot API client.
 * @returns text and document senders plus configuration status.
 */
export function createSender(options) {
  const { ctx, config, log, client } = options
  let chain = Promise.resolve()
  /** Rich messages are new in the Bot API; stop trying once the server says it cannot. */
  let richEnabled = true

  /**
   * Queue one task behind every earlier task.
   * @param task - the operation to run.
   * @returns the task's result.
   */
  function enqueue(task) {
    const run = chain.then(task, task)
    chain = run.then(() => undefined, () => undefined)
    return run
  }

  /**
   * Resolve the bot token or explain what is missing.
   * @returns the token.
   */
  async function requireToken() {
    const token = await resolveToken(ctx, config.tokenEnv)
    if (token === undefined) {
      throw new NotConfiguredError(`No Telegram bot token is configured for ${config.tokenEnv}.`)
    }
    return token
  }

  /**
   * Explain what is missing before any network call.
   */
  function requireChat() {
    if (config.chatId.length === 0) {
      throw new NotConfiguredError('No Telegram chat id is configured. Run the telegram tool with action "setup".')
    }
  }

  /**
   * Send one formatted message, falling back to plain text when Telegram
   * rejects the markup.
   * @param text - Telegram HTML.
   * @param signal - optional cancellation.
   * @returns the sent message.
   */
  async function sendText(text, signal) {
    requireChat()
    const token = await requireToken()
    try {
      await enqueue(() => withRetry(() => client.sendMessage(token, {
        chatId: config.chatId,
        text,
        threadId: config.messageThreadId,
        signal,
        html: true,
      }), { signal }))
      return { plainFallback: false }
    } catch (error) {
      if (!isEntityError(error)) throw error
      log.warn('Telegram rejected the formatting; resending as plain text')
      await enqueue(() => withRetry(() => client.sendMessage(token, {
        chatId: config.chatId,
        text: stripHtml(text),
        threadId: config.messageThreadId,
        signal,
        html: false,
      }), { signal }))
      return { plainFallback: true }
    }
  }

  /**
   * Send one report as a rich message so headings, lists, and tables render as
   * such, degrading to the flat HTML form when the server refuses the method.
   * @param markdown - the report body.
   * @param signal - optional cancellation.
   * @returns which transport delivered it, and whether markup had to be dropped.
   */
  async function sendReport(markdown, signal) {
    requireChat()
    const token = await requireToken()
    if (richEnabled) {
      try {
        await enqueue(() => withRetry(() => client.sendRichMessage(token, {
          chatId: config.chatId,
          markdown,
          threadId: config.messageThreadId,
          signal,
        }), { signal }))
        return { rich: true, plainFallback: false }
      } catch (error) {
        const rejected = error instanceof TelegramError && [400, 404, 405].includes(error.status)
        if (!rejected) throw error
        if (/not found|unknown method|unsupported/i.test(error.message)) richEnabled = false
        log.warn(`rich message rejected (${error.message}); sending a flat formatted message instead`)
      }
    }
    const flat = toTelegramHtml(markdown, { limit: SAFE_LIMIT }).html
    if (flat.length === 0) return { rich: false, plainFallback: false }
    const outcome = await sendText(flat, signal)
    return { rich: false, plainFallback: outcome.plainFallback }
  }

  /**
   * Describe how one file will be delivered.
   * @param file - candidate file.
   * @returns `single`, `split`, or a refusal reason.
   */
  function deliveryMode(file) {
    if (file.size <= config.maxFileBytes) return { kind: 'single' }
    if (!config.splitOversizeFiles) {
      return {
        kind: 'refused',
        reason: `${formatBytes(file.size)} exceeds the ${formatBytes(config.maxFileBytes)} limit and splitting is disabled`,
      }
    }
    return { kind: 'split' }
  }

  /**
   * Compose one document caption.
   * @param file - the uploaded file.
   * @param prefix - formatted header line, if any.
   * @param part - split part, when this caption belongs to one.
   * @returns HTML and plain variants of the caption.
   */
  function captionFor(file, prefix, part) {
    const suffix = part === undefined ? '' : ` · part ${part.index}/${part.count}`
    const head = typeof prefix === 'string' && prefix.length > 0 ? `${prefix}\n` : ''
    const known = typeof file.version === 'string' && file.version.length > 0
    const versionHtml = known ? ` · version ${escapeHtml(file.version)}` : ''
    const versionPlain = known ? ` · version ${file.version}` : ''
    return {
      html: `${head}<code>${escapeHtml(file.name)}</code> · ${formatBytes(file.size)}${versionHtml}${suffix}`,
      plain: `${stripHtml(head)}${file.name} · ${formatBytes(file.size)}${versionPlain}${suffix}`,
    }
  }

  /**
   * Upload one document, retrying as plain text when the caption markup fails.
   * @param token - bot token.
   * @param file - the file.
   * @param filePath - path to upload, which differs for split parts.
   * @param part - split part metadata, when applicable.
   * @param options - caption prefix and cancellation.
   */
  async function upload(token, file, filePath, part, options) {
    const caption = captionFor(file, options.captionPrefix, part)
    const base = {
      chatId: config.chatId,
      filePath,
      threadId: config.messageThreadId,
      signal: options.signal,
    }
    try {
      await enqueue(() => withRetry(() => client.uploadDocument(token, { ...base, caption: caption.html, captionHtml: true }), { signal: options.signal }))
    } catch (error) {
      if (!isEntityError(error)) throw error
      log.warn(`Telegram rejected the caption formatting for ${file.name}; resending as plain text`)
      await enqueue(() => withRetry(() => client.uploadDocument(token, { ...base, caption: caption.plain, captionHtml: false }), { signal: options.signal }))
    }
  }

  /**
   * Upload one file, splitting it when it exceeds the ceiling.
   * @param file - the file to upload.
   * @param token - bot token.
   * @param options - caption prefix and cancellation.
   * @returns whether it was delivered and why not.
   */
  async function uploadOne(file, token, options) {
    const mode = deliveryMode(file)
    if (mode.kind === 'refused') return { delivered: false, reason: mode.reason }

    if (mode.kind === 'single') {
      try {
        await upload(token, file, file.path, undefined, options)
        log.info(`sent ${file.name} (${formatBytes(file.size)})`)
        return { delivered: true }
      } catch (error) {
        return { delivered: false, reason: error instanceof Error ? error.message : String(error) }
      }
    }

    let parts
    try {
      parts = await splitFile(file, config.splitPartBytes)
    } catch (error) {
      return { delivered: false, reason: error instanceof Error ? error.message : String(error) }
    }
    let uploaded = 0
    let failure
    try {
      for (const part of parts) {
        await upload(token, file, part.path, part, options)
        uploaded += 1
      }
      log.info(`sent ${file.name} (${formatBytes(file.size)}) in ${parts.length} parts`)
    } catch (error) {
      failure = `part ${uploaded + 1}/${parts.length} failed: ${error instanceof Error ? error.message : String(error)}`
    } finally {
      await discardParts(parts)
    }
    if (failure !== undefined) return { delivered: false, reason: failure }
    return { delivered: true, parts: parts.length }
  }

  /**
   * Upload files one at a time, recording per-file outcomes.
   * @param files - files to upload.
   * @param options - caption prefix and cancellation.
   * @returns sent entries (with a `parts` count when split) and failures.
   */
  async function sendFiles(files, options = {}) {
    requireChat()
    const token = await requireToken()
    const sent = []
    const failed = []
    for (const file of files) {
      const outcome = await uploadOne(file, token, options)
      if (outcome.delivered) {
        sent.push(outcome.parts === undefined ? file : { ...file, parts: outcome.parts })
      } else {
        failed.push({ file, reason: outcome.reason })
        log.warn(`could not send ${file.name}: ${outcome.reason}`)
      }
    }
    return { sent, failed }
  }

  /**
   * Send the images a round produced as inline photos.
   * @param images - resolved images with a host path or raw bytes.
   * @param options - caption prefix and cancellation.
   * @returns sent and failed entries.
   */
  async function sendImages(images, options = {}) {
    requireChat()
    const token = await requireToken()
    const prefix = typeof options.captionPrefix === 'string' ? options.captionPrefix : ''
    const sent = []
    const failed = []
    for (const image of images) {
      const caption = `${prefix}${prefix.length > 0 ? '\n' : ''}<i>${escapeHtml(image.name)}</i>`
      const base = {
        chatId: config.chatId,
        threadId: config.messageThreadId,
        signal: options.signal,
        ...(typeof image.path === 'string'
          ? { filePath: image.path }
          : { data: image.bytes, fileName: image.name, mediaType: image.mediaType }),
      }
      try {
        await enqueue(() => withRetry(() => client.uploadPhoto(token, { ...base, caption }), { signal: options.signal }))
        sent.push(image)
        log.info(`sent image ${image.name}`)
        continue
      } catch (error) {
        if (isEntityError(error)) {
          log.warn('Telegram rejected the image caption formatting; resending without it')
        } else if (error instanceof TelegramError) {
          // Too large or an unsupported raster: fall back to a document.
          log.warn(`photo upload failed for ${image.name} (${error.message}); sending it as a file`)
        } else {
          failed.push({ image, reason: error instanceof Error ? error.message : String(error) })
          continue
        }
      }
      try {
        await enqueue(() => withRetry(() => client.uploadDocument(token, {
          ...base,
          caption: stripHtml(caption),
          captionHtml: false,
        }), { signal: options.signal }))
        sent.push(image)
        log.info(`sent image ${image.name} as a file`)
      } catch (error) {
        failed.push({ image, reason: error instanceof Error ? error.message : String(error) })
        log.warn(`could not send image ${image.name}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    return { sent, failed }
  }

  /**
   * Describe the current delivery configuration without revealing the token.
   * @returns a multi-line status report.
   */
  async function statusText() {
    const token = await resolveToken(ctx, config.tokenEnv)
    const lines = [
      `Telegram file delivery: ${config.enabled ? 'enabled' : 'disabled'}.`,
      `Chat id: ${config.chatId.length > 0 ? config.chatId : 'not set'}.`,
      `Bot token: ${token === undefined ? `not set (${config.tokenEnv})` : `configured (${config.tokenEnv})`}.`,
      `API: ${client.apiRoot}.`,
      `File types: ${config.fileTypes.join(', ')}.`,
      `Limits: up to ${config.maxFiles} files per turn, ${formatBytes(config.maxFileBytes)} each.`,
      config.splitOversizeFiles
        ? `Large files: split into ${formatBytes(config.splitPartBytes)} parts, then rejoined by the receiver.`
        : 'Large files: skipped when above the limit.',
      `Trigger: ${config.onlyCompleted ? 'completed turns only' : 'every turn end'}${config.includeSubagents ? ', subagent sessions included' : ''}.`,
    ]
    if (config.dryRun) lines.push('Dry run: reports are logged instead of sent.')
    return lines.join('\n')
  }

  return { sendText, sendReport, sendFiles, sendImages, statusText, requireToken, deliveryMode }
}
