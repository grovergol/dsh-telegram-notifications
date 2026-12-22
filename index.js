/**
 * Telegram file delivery for DeepSeek Harness.
 *
 * Watches each Session's turn boundary, collects the files the turn produced in
 * the workspace, and uploads the matching ones to a Telegram chat. Also exposes
 * a `telegram` tool for status, one-off sends, and first-time setup.
 */
import { promises as fsp } from 'node:fs'
import path from 'node:path'
import { extensionOf, isSensitiveName, normalizeConfig } from './src/config.js'
import { createArtifactStore } from './src/artifacts.js'
import { dropContentDuplicates } from './src/dedupe.js'
import { findTurnFiles } from './src/scan.js'
import { formatBytes } from './src/format.js'
import { escapeHtml } from './src/markdown.js'
import { registerSettingsRoute } from './src/routes.js'
import { createSender } from './src/sender.js'
import { createSettingsStore, hasDelivery } from './src/session-settings.js'
import { buildReport, headerLine } from './src/summaries.js'
import { createTargetStore } from './src/target.js'
import { createTool } from './src/tool.js'
import { createTelegramClient } from './src/telegram.js'
import { annotateVersions } from './src/version.js'

/** Stable Loader identity. */
export const name = 'telegram-files'

/** Services this plugin needs; without them it stays inactive rather than throwing. */
export const inject = ['tools', 'workingDirectory']

/**
 * Build a logger that degrades to the console when the Host has none.
 * @param ctx - plugin context.
 * @returns leveled logging functions.
 */
function createLogger(ctx) {
  let base
  try {
    base = typeof ctx.logger === 'function' ? ctx.logger(name) : undefined
  } catch {
    base = undefined
  }
  const write = (level, args) => {
    if (base && typeof base[level] === 'function') {
      try {
        base[level](...args)
        return
      } catch {
        // Fall through to the console.
      }
    }
    const line = args
      .map(argument => typeof argument === 'string' ? argument : argument instanceof Error ? argument.message : JSON.stringify(argument))
      .join(' ')
    if (level === 'error') console.error(`[${name}]`, line)
    else if (level === 'warn') console.warn(`[${name}]`, line)
    else console.log(`[${name}]`, line)
  }
  return {
    info: (...args) => write('info', args),
    warn: (...args) => write('warn', args),
    error: (...args) => write('error', args),
  }
}

/**
 * Describe an unknown failure for a log line.
 * @param error - the thrown value.
 * @returns a message.
 */
function describeError(error) {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Normalize a path for prefix comparison.
 * @param value - path.
 * @returns a comparable, lower-cased, separator-normalized path.
 */
function comparablePath(value) {
  const resolved = path.resolve(value)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

/**
 * Register turn-end delivery and the model-facing tool.
 * @param ctx - plugin context.
 * @param rawConfig - the Loader row's configuration.
 */
export function apply(ctx, rawConfig) {
  const config = normalizeConfig(rawConfig)
  const log = createLogger(ctx)
  const client = createTelegramClient({ apiBase: config.apiBase })
  const sender = createSender({ ctx, config, log, client })
  const store = createSettingsStore({ config, log })
  const artifacts = createArtifactStore({ log })
  const target = createTargetStore({ log })

  // The chat id also lives in this plugin's own state: a profile patch rewritten
  // by an unrelated plugin installation must not disconnect a configured chat.
  void target.read()
    .then(stored => {
      if (stored.chatId.length > 0 && config.chatId.length === 0) config.chatId = stored.chatId
    })
    .catch(error => log.warn(`could not read the delivery target: ${describeError(error)}`))

  /** @type {Map<string, { turn: number | undefined, startMs: number }>} */
  const turnStarts = new Map()
  /** @type {Map<string, Map<string, string>>} */
  const delivered = new Map()
  /** @type {Map<string, string>} */
  const lastAnswer = new Map()
  /** @type {Map<string, Map<string, object>>} */
  const turnImages = new Map()
  /** @type {Map<string, object[]>} */
  const lastImages = new Map()
  /** @type {Set<string>} */
  const running = new Set()
  const warned = new Set()

  /**
   * Log a condition once per plugin instance.
   * @param key - deduplication key.
   * @param message - log message.
   */
  function warnOnce(key, message) {
    if (warned.has(key)) return
    warned.add(key)
    log.warn(message)
  }

  /**
   * Resolve the directory a Session works in.
   * @param session - the Session.
   * @returns the effective directory, or undefined.
   */
  function resolveRoot(session) {
    try {
      const directory = ctx.workingDirectory.get(session)
      if (typeof directory === 'string' && directory.length > 0) return directory
    } catch {
      // Fall back to the session header.
    }
    const fromHeader = session?.header?.cwd
    return typeof fromHeader === 'string' && fromHeader.length > 0 ? fromHeader : undefined
  }

  /**
   * Resolve the chat's display name so every message says where it came from.
   * @param session - the Session.
   * @returns the title, or a short id-based fallback.
   */
  function resolveChatTitle(session) {
    try {
      const service = typeof ctx.get === 'function' ? ctx.get('sessionTitle') : undefined
      const snapshot = service?.get?.(session)
      const title = snapshot?.title
      if (typeof title === 'string' && title.trim().length > 0) return title.trim()
    } catch {
      // Fall through to the id-based label.
    }
    const id = session?.id
    return typeof id === 'string' && id.length > 0 ? `Chat ${id.slice(0, 8)}` : 'Chat'
  }

  /**
   * Turn a recorded workspace summary into absolute file paths.
   * @param summary - the `workspace/changes` summary.
   * @returns absolute paths.
   */
  function summaryPaths(summary) {
    const cwd = typeof summary?.cwd === 'string' && summary.cwd.length > 0 ? summary.cwd : undefined
    const files = Array.isArray(summary?.files) ? summary.files : []
    const paths = []
    for (const entry of files) {
      const value = entry?.path
      if (typeof value !== 'string' || value.length === 0) continue
      paths.push(path.isAbsolute(value) ? value : (cwd === undefined ? value : path.resolve(cwd, value)))
    }
    return paths
  }

  /**
   * Attribute one announced change set to the Session that produced it.
   * @param session - the Session.
   * @param seq - the `workspace/changes` event sequence.
   */
  function recordChanges(session, seq) {
    const changes = typeof ctx.get === 'function' ? ctx.get('workspaceChanges') : undefined
    const summary = changes?.summary?.(session.id, seq)
    if (summary === undefined) return
    void artifacts
      .record(session.id, summaryPaths(summary))
      .catch(error => log.warn(`could not record artifacts: ${describeError(error)}`))
  }

  /**
   * Index the turns already present in live Sessions, so `Send now` works for
   * chats that ran before this index existed.
   */
  function seedArtifacts() {
    try {
      const agents = typeof ctx.get === 'function' ? ctx.get('agents') : undefined
      const changes = typeof ctx.get === 'function' ? ctx.get('workspaceChanges') : undefined
      if (typeof agents?.list !== 'function' || typeof changes?.summary !== 'function') return
      for (const agent of agents.list()) {
        const session = agent?.session
        if (session === undefined || typeof session.snapshotEvents !== 'function') continue
        for (const event of session.snapshotEvents()) {
          if (event?.type !== 'workspace/changes') continue
          const summary = changes.summary(session.id, event.seq)
          if (summary === undefined) continue
          void artifacts
            .record(session.id, summaryPaths(summary))
            .catch(error => log.warn(`could not seed artifacts: ${describeError(error)}`))
        }
      }
    } catch (error) {
      log.warn(`could not seed the artifact index: ${describeError(error)}`)
    }
  }

  /** @type {Map<string, Array<{ start: number, end: number }>>} */
  const turnWindows = new Map()

  /**
   * Remember the time span one round occupied.
   * @param sessionId - the chat.
   * @param start - turn start time.
   * @param end - turn end time.
   */
  function addTurnWindow(sessionId, start, end) {
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return
    const windows = turnWindows.get(sessionId) ?? []
    windows.push({ start, end })
    if (windows.length > 200) windows.splice(0, windows.length - 200)
    turnWindows.set(sessionId, windows)
  }

  /**
   * Rebuild turn windows from the log of every live Session, so a chat that ran
   * before this plugin was loaded still has attribution.
   */
  function seedTurnWindows() {
    try {
      const agents = typeof ctx.get === 'function' ? ctx.get('agents') : undefined
      if (typeof agents?.list !== 'function') return
      for (const agent of agents.list()) {
        const session = agent?.session
        if (session === undefined || typeof session.snapshotEvents !== 'function') continue
        let start
        for (const event of session.snapshotEvents()) {
          if (event?.type === 'turn/start') {
            start = typeof event.time === 'number' ? event.time : undefined
            continue
          }
          if (event?.type === 'turn/end' && start !== undefined) {
            addTurnWindow(session.id, start, typeof event.time === 'number' ? event.time : start)
            start = undefined
          }
        }
      }
    } catch (error) {
      log.warn(`could not seed turn windows: ${describeError(error)}`)
    }
  }

  /**
   * Remember the images one message carried, in order and without duplicates.
   * @param sessionId - the chat.
   * @param content - the message content blocks.
   */
  function collectImages(sessionId, content) {
    if (!Array.isArray(content)) return
    for (const block of content) {
      if (block?.type !== 'image' || block.attachment === undefined) continue
      const ref = block.attachment
      if (typeof ref.attachmentId !== 'string') continue
      const bucket = turnImages.get(sessionId) ?? new Map()
      if (!bucket.has(ref.attachmentId)) bucket.set(ref.attachmentId, ref)
      turnImages.set(sessionId, bucket)
    }
  }

  /**
   * File extension for an image media type.
   * @param mediaType - declared media type.
   * @returns the extension.
   */
  function extensionFor(mediaType) {
    if (mediaType === 'image/jpeg') return 'jpg'
    if (mediaType === 'image/webp') return 'webp'
    if (mediaType === 'image/gif') return 'gif'
    return 'png'
  }

  /**
   * Turn attachment references into something sendable, preferring the host file.
   * @param refs - image references from the session log.
   * @returns resolved images.
   */
  async function resolveImages(refs) {
    const attachments = typeof ctx.get === 'function' ? ctx.get('attachments') : undefined
    if (!attachments) return []
    const resolved = []
    for (const ref of refs) {
      if (resolved.length >= config.maxImages) break
      const name = typeof ref.name === 'string' && ref.name.length > 0
        ? ref.name
        : `image-${resolved.length + 1}.${extensionFor(ref.mediaType)}`
      try {
        const hostPath = typeof attachments.imageHostPath === 'function'
          ? attachments.imageHostPath(ref)
          : undefined
        if (typeof hostPath === 'string' && hostPath.length > 0) {
          resolved.push({ name, path: hostPath, mediaType: ref.mediaType })
          continue
        }
        const stored = typeof attachments.readImage === 'function'
          ? await attachments.readImage(ref)
          : undefined
        if (stored?.data !== undefined) {
          resolved.push({ name, bytes: stored.data, mediaType: ref.mediaType })
        }
      } catch (error) {
        log.warn(`could not read image ${name}: ${describeError(error)}`)
      }
    }
    return resolved
  }

  /**
   * Rebuild the last round's images and closing answer from the Session log.
   *
   * The live registries are lost when the plugin reloads, so `Send now` would
   * otherwise forget the screenshots a previous round produced. The log is the
   * durable source of truth.
   * @param session - the Session.
   * @returns the last round's image references and assistant text.
   */
  function lastRoundFromLog(session) {
    const empty = { images: [], answer: '' }
    if (typeof session?.snapshotEvents !== 'function') return empty
    let events
    try {
      events = session.snapshotEvents()
    } catch {
      return empty
    }
    if (!Array.isArray(events) || events.length === 0) return empty
    let start = -1
    for (let index = events.length - 1; index >= 0; index -= 1) {
      if (events[index]?.type === 'turn/start') {
        start = index
        break
      }
    }
    if (start < 0) return empty
    const images = new Map()
    let answer = ''
    for (let index = start; index < events.length; index += 1) {
      const event = events[index]
      const content = event?.data?.message?.content
      if (event?.type === 'tool/result') {
        if (Array.isArray(content)) {
          for (const block of content) {
            if (block?.type === 'image' && typeof block.attachment?.attachmentId === 'string') {
              images.set(block.attachment.attachmentId, block.attachment)
            }
          }
        }
        continue
      }
      if (event?.type === 'assistant/message' && Array.isArray(content)) {
        for (const block of content) {
          if (block?.type === 'image' && typeof block.attachment?.attachmentId === 'string') {
            images.set(block.attachment.attachmentId, block.attachment)
          }
        }
        const text = content
          .filter(block => block?.type === 'text' && typeof block.text === 'string')
          .map(block => block.text)
          .join('\n')
          .trim()
        if (text.length > 0) answer = text
      }
    }
    return { images: [...images.values()], answer }
  }

  /**
   * Whether a workspace is one the user asked to report.
   * @param root - workspace directory.
   * @returns whether the session is in scope.
   */
  function inScope(root) {
    if (config.workspaces.length === 0) return true
    const candidate = comparablePath(root)
    return config.workspaces.some(prefix => {
      const normalized = comparablePath(prefix)
      return candidate === normalized || candidate.startsWith(`${normalized}${path.sep}`)
    })
  }

  /**
   * Deliver the files one turn produced.
   * @param session - the Session that ended a turn.
   * @param event - the `turn/end` event.
   * @param started - the matching `turn/start` record, when observed.
   */
  async function handleTurnEnd(session, event, started) {
    const reason = event?.data?.reason?.kind
    if (config.onlyCompleted && reason !== 'completed') return
    if (!config.includeSubagents && session?.header?.origin === 'subagent') return
    if (config.chatId.length === 0) {
      warnOnce('chat-id', 'No Telegram chat id is configured yet; run the telegram tool with action "setup".')
      return
    }
    const settings = await store.read(session.id)
    if (!hasDelivery(settings)) return
    const root = resolveRoot(session)
    if (root === undefined) {
      warnOnce('no-root', 'A turn ended in a Session without a workspace directory; nothing was sent.')
      return
    }
    if (!inScope(root)) return

    const until = typeof event?.time === 'number' ? event.time + 500 : Date.now()
    const since = started === undefined ? until - config.fallbackWindowMs : started.startMs - 1000
    const scan = await findTurnFiles({
      root,
      sinceMs: since,
      untilMs: until,
      fileTypes: config.fileTypes,
      maxFileBytes: config.maxScannedFileBytes,
      maxDepth: config.maxDepth,
      maxScannedEntries: config.maxScannedEntries,
      maxResults: Math.max(config.maxFiles * 20, 200),
      excludeDirectories: config.excludeDirectories,
      allowSensitive: config.allowSensitive,
    })

    const sessionKey = session.id
    const alreadySent = delivered.get(sessionKey) ?? new Map()
    const fresh = scan.files.filter(file => alreadySent.get(file.path) !== `${file.mtimeMs}:${file.size}`)
    const unique = await dropContentDuplicates(fresh, log)
    const selected = unique.slice(0, config.maxFiles)
    await annotateVersions(selected, root)
    const answer = lastAnswer.get(sessionKey) ?? ''
    const turn = event?.data?.turn
    const chat = resolveChatTitle(session)

    // Nothing produced, no summary, and no images requested: nothing to say.
    const turnImageRefs = [...(turnImages.get(sessionKey)?.values() ?? [])]
    const quiet = unique.length === 0 && !settings.summary && !(settings.images && turnImageRefs.length > 0)
    if (quiet) {
      if (scan.truncated) warnOnce('truncated', 'The workspace scan hit its entry limit; some files may not have been considered. Raise maxScannedEntries if tasks produce files deeper in the tree.')
      return
    }

    if (config.dryRun) {
      log.info(`dry run: would report ${selected.map(file => file.name).join(', ') || 'no files'} (summary ${settings.summary ? 'on' : 'off'})`)
      return
    }

    try {
      if (settings.summary) {
        const report = buildReport({
          root,
          chat,
          turn,
          files: selected,
          answer,
          found: unique.length,
        })
        await sender.sendReport(report)
      }
      if (settings.apk && selected.length > 0) {
        const delivery = await sender.sendFiles(selected, { captionPrefix: headerLine({ root, chat }) })
        for (const file of delivery.sent) alreadySent.set(file.path, `${file.mtimeMs}:${file.size}`)
        delivered.set(sessionKey, alreadySent)
        if (delivery.failed.length > 0) {
          log.warn(`${delivery.failed.length} file(s) could not be delivered: ${delivery.failed.map(entry => `${entry.file.name} (${entry.reason})`).join('; ')}`)
        }
        const splitFiles = delivery.sent.filter(file => typeof file.parts === 'number')
        if (splitFiles.length > 0) {
          const lines = splitFiles.map(file => [
            `• <code>${escapeHtml(file.name)}</code> — ${file.parts} parts`,
            `<code>cat ${escapeHtml(file.name)}.part* &gt; ${escapeHtml(file.name)}</code>`,
          ].join('\n'))
          try {
            await sender.sendText([
              '<b>Split delivery</b>',
              '<i>The file was larger than Telegram accepts in one message.</i>',
              ...lines,
              'Run that in Termux on the phone or on a computer, then install the rebuilt file.',
            ].join('\n\n'))
          } catch (error) {
            log.warn(`could not send the reassembly note: ${describeError(error)}`)
          }
        }
      }
      if (settings.images && turnImageRefs.length > 0) {
        const resolved = await resolveImages(turnImageRefs)
        if (resolved.length > 0) {
          const images = await sender.sendImages(resolved, { captionPrefix: headerLine({ root, chat }) })
          if (images.failed.length > 0) {
            log.warn(`${images.failed.length} image(s) could not be delivered: ${images.failed.map(entry => `${entry.image.name} (${entry.reason})`).join('; ')}`)
          }
        }
      }
    } catch (error) {
      warnOnce('send-failure', `Telegram delivery failed: ${describeError(error)}`)
    }
  }

  /**
   * Deliver this chat's notification immediately, on demand.
   *
   * It ignores the master switch, because the user asked for it right now, but
   * still honours the summary and APK switches. Unlike automatic delivery it
   * looks at the whole workspace, not just the current round, so an older build
   * can be pushed after the fact.
   * @param sessionId - the Session id reported by the browser.
   * @returns the outcome shown in the dropdown.
   */
  async function sendNow(sessionId) {
    if (config.chatId.length === 0) return { ok: false, message: 'No Telegram chat is configured yet.' }
    const agents = typeof ctx.get === 'function' ? ctx.get('agents') : undefined
    const agent = agents?.get?.(sessionId)
    const session = agent?.session
    if (session === undefined) {
      return { ok: false, message: 'This chat is not open in the running app, so its workspace cannot be read. Open the chat and try again.' }
    }
    const root = resolveRoot(session)
    if (root === undefined) return { ok: false, message: 'This chat has no workspace directory.' }
    if (config.dryRun) return { ok: true, message: 'Dry run is on, so nothing was sent.' }
    const settings = await store.read(session.id)
    const chat = resolveChatTitle(session)
    // Only files this chat produced: what the harness attributed to its rounds,
    // plus anything modified inside one of its own turn windows (a shell build
    // never appears in `workspace/changes`). The workspace is shared, so a plain
    // directory scan would leak another chat's artifacts.
    const recorded = await artifacts.list(session.id)
    const candidates = new Map()
    const consider = (filePath, stat) => {
      if (stat.size <= 0 || stat.size > config.maxScannedFileBytes) return
      const name = path.basename(filePath)
      if (!config.fileTypes.includes('*') && !config.fileTypes.includes(extensionOf(name))) return
      if (!config.allowSensitive && isSensitiveName(name)) return
      candidates.set(filePath, { path: filePath, name, size: stat.size, mtimeMs: stat.mtimeMs })
    }
    for (const filePath of recorded) {
      try {
        const stat = await fsp.stat(filePath)
        if (stat.isFile()) consider(filePath, stat)
      } catch {
        // Recorded file was removed; ignore it.
      }
    }
    const windows = turnWindows.get(session.id) ?? []
    if (windows.length > 0) {
      const scan = await findTurnFiles({
        root,
        sinceMs: Math.min(...windows.map(window => window.start)) - 1000,
        untilMs: Math.max(...windows.map(window => window.end)) + 1000,
        fileTypes: config.fileTypes,
        maxFileBytes: config.maxScannedFileBytes,
        maxDepth: config.maxDepth,
        maxScannedEntries: config.maxScannedEntries,
        maxResults: Math.max(config.maxFiles * 20, 200),
        excludeDirectories: config.excludeDirectories,
        allowSensitive: config.allowSensitive,
      })
      for (const file of scan.files) {
        const inside = windows.some(window => file.mtimeMs >= window.start - 1000 && file.mtimeMs <= window.end + 2000)
        if (inside) consider(file.path, { size: file.size, mtimeMs: file.mtimeMs })
      }
    }
    const ordered = [...candidates.values()].sort((left, right) => right.mtimeMs - left.mtimeMs)
    const alreadySent = delivered.get(session.id) ?? new Map()
    const fresh = ordered.filter(file => alreadySent.get(file.path) !== `${file.mtimeMs}:${file.size}`)
    const unique = await dropContentDuplicates(fresh.slice(0, config.maxFiles * 4), log)
    const selected = settings.apk ? unique.slice(0, config.maxFiles) : []
    await annotateVersions(selected, root)
    // Prefer the live registries, then fall back to the log so a manual push
    // still carries the last round's answer and screenshots after a reload.
    const fromLog = lastRoundFromLog(session)
    const answer = fromLog.answer.length > 0 ? fromLog.answer : (lastAnswer.get(session.id) ?? '')
    const remembered = lastImages.get(session.id) ?? []
    const pendingImages = settings.images
      ? (remembered.length > 0 ? remembered : fromLog.images)
      : []
    if (!settings.summary && selected.length === 0 && pendingImages.length === 0) {
      if (!settings.apk && !settings.images) {
        return { ok: false, message: 'Nothing to send: every switch is off for this chat.' }
      }
      if (!settings.apk) {
        return { ok: false, message: 'Nothing to send: this chat has no recorded images yet.' }
      }
      if (recorded.length === 0 && windows.length === 0) {
        return {
          ok: false,
          message: 'This chat has no recorded rounds yet, so there is nothing to attach. Ask the assistant to send a specific path instead.',
        }
      }
      if (unique.length === 0) {
        return { ok: false, message: 'Nothing to send: every file this chat produced has already been sent.' }
      }
      return { ok: false, message: 'Nothing to send.' }
    }
    const parts = []
    try {
      if (settings.summary) {
        const report = buildReport({
          root,
          chat,
          files: selected,
          answer,
          found: unique.length,
        })
        await sender.sendReport(report)
        parts.push('the summary')
      }
      if (selected.length > 0) {
        const delivery = await sender.sendFiles(selected, { captionPrefix: headerLine({ root, chat }) })
        for (const file of delivery.sent) alreadySent.set(file.path, `${file.mtimeMs}:${file.size}`)
        delivered.set(session.id, alreadySent)
        if (delivery.sent.length > 0) parts.push(`${delivery.sent.length} file${delivery.sent.length === 1 ? '' : 's'}`)
        if (delivery.failed.length > 0) parts.push(`${delivery.failed.length} failed`)
      }
      if (pendingImages.length > 0) {
        const resolved = await resolveImages(pendingImages)
        if (resolved.length > 0) {
          const images = await sender.sendImages(resolved, { captionPrefix: headerLine({ root, chat }) })
          if (images.sent.length > 0) parts.push(`${images.sent.length} image${images.sent.length === 1 ? '' : 's'}`)
          if (images.failed.length > 0) parts.push(`${images.failed.length} failed`)
        }
      }
    } catch (error) {
      return { ok: false, message: `Could not send: ${describeError(error)}` }
    }
    return { ok: true, message: parts.length > 0 ? `Sent ${parts.join(' and ')}.` : 'Nothing was sent.' }
  }

  ctx.on('session/event', (session, event) => {
    if (event === undefined || typeof event.type !== 'string') return
    if (event.type === 'turn/start') {
      turnStarts.set(session.id, { turn: event.data?.turn, startMs: typeof event.time === 'number' ? event.time : Date.now() })
      turnImages.delete(session.id)
      return
    }
    if (event.type === 'assistant/message') {
      const content = event.data?.message?.content
      collectImages(session.id, content)
      if (Array.isArray(content)) {
        const text = content
          .filter(block => block?.type === 'text' && typeof block.text === 'string')
          .map(block => block.text)
          .join('\n')
          .trim()
        if (text.length > 0) lastAnswer.set(session.id, text)
      }
      return
    }
    if (event.type === 'tool/result') {
      collectImages(session.id, event.data?.message?.content)
      return
    }
    if (event.type === 'workspace/changes') {
      recordChanges(session, event.seq)
      return
    }
    if (event.type !== 'turn/end') return
    const started = turnStarts.get(session.id)
    turnStarts.delete(session.id)
    // Attribution is needed even for chats that never send, so record the span
    // before any delivery decision.
    if (started !== undefined) {
      addTurnWindow(session.id, started.startMs, typeof event.time === 'number' ? event.time : Date.now())
    }
    const images = [...(turnImages.get(session.id)?.values() ?? [])]
    if (images.length > 0) lastImages.set(session.id, images)
    if (!config.enabled) return
    if (running.has(session.id)) return
    running.add(session.id)
    void handleTurnEnd(session, event, started)
      .catch(error => log.warn(`turn delivery failed: ${describeError(error)}`))
      .finally(() => running.delete(session.id))
  })

  try {
    const definition = createTool({
      ctx,
      config,
      log,
      sender,
      resolveRoot,
      resolveChatTitle,
      client,
      target,
      routeStatus: () => routeState.status,
    })
    ctx.effect(() => ctx.tools.register(definition))
  } catch (error) {
    warnOnce('tool-registration', `The telegram tool could not be registered: ${describeError(error)}`)
  }

  let routeState = { status: 'not attempted' }
  try {
    routeState = registerSettingsRoute({ ctx, config, log, store, sendNow, client, target, sender })
  } catch (error) {
    routeState = { status: `failed: ${describeError(error)}` }
    warnOnce('route-registration', `The per-chat settings route could not be registered: ${describeError(error)}`)
  }

  seedArtifacts()
  seedTurnWindows()

  if (config.enabled) {
    log.info(`watching turns; ${config.fileTypes.join(', ')} up to ${formatBytes(config.maxFileBytes)} will be sent to ${config.chatId.length > 0 ? `chat ${config.chatId}` : 'a chat that is not configured yet'}`)
  }
}
