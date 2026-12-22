/** The model-facing `telegram` tool. */
import { promises as fsp } from 'node:fs'
import path from 'node:path'
import { isSensitiveName } from './config.js'
import { dropContentDuplicates } from './dedupe.js'
import { formatBytes, workspaceLabel } from './format.js'
import { escapeHtml } from './markdown.js'
import { runSetup } from './setup.js'
import { headerLine, escapeMd } from './summaries.js'
import { annotateVersions } from './version.js'

const DESCRIPTION = [
  'Send files from this workspace to the user\'s Telegram chat.',
  'Per-chat switches decide whether completed turns report automatically, so files arrive on their own once the user enables notifications;',
  'use `send` when the user names a specific file or when delivery is switched off.',
  '`status` reports whether delivery is configured;',
  '`setup` verifies the bot token and chat id and saves them (ask the user for the token from @BotFather);',
  '`send` uploads the files you name;',
  '`test` sends a formatted sample report so the connection and its styling can be checked.',
].join(' ')

const PARAMETERS = {
  type: 'object',
  properties: {
    action: {
      type: 'string',
      enum: ['status', 'setup', 'send', 'test'],
      description: 'status: report configuration. setup: verify and save the token and chat id. send: upload files. test: send a formatted sample report.',
    },
    files: {
      type: 'array',
      items: { type: 'string' },
      description: 'For `send`: file paths, relative to the session working directory or absolute.',
    },
    caption: {
      type: 'string',
      description: 'Optional note prefixed to each uploaded file.',
    },
    token: {
      type: 'string',
      description: 'For `setup`: the bot token from @BotFather. Omit when the token is already stored.',
    },
    chatId: {
      type: 'string',
      description: 'For `setup`: the target chat id. Omit to use the most recent chat that messaged the bot.',
    },
  },
  required: ['action'],
}

/**
 * Normalize one explicit path argument.
 * @param value - candidate value.
 * @returns the trimmed path, or an empty string.
 */
function pathArgument(value) {
  return typeof value === 'string' ? value.trim() : ''
}

/**
 * Build the tool definition.
 * @param options - context, configuration, logger, sender, and the session-directory resolver.
 * @returns a registry-ready tool definition.
 */
export function createTool(options) {
  const { ctx, config, log, sender, resolveRoot, resolveChatTitle, client, target, routeStatus } = options

  /**
   * Resolve one explicit path against the session working directory.
   * @param raw - path argument.
   * @param root - session working directory.
   * @returns an absolute path.
   */
  function absolutePath(raw, root) {
    return path.isAbsolute(raw) ? path.normalize(raw) : path.resolve(root, raw)
  }

  /**
   * Collect existing, sendable files named by the caller.
   * @param requested - path arguments.
   * @param root - session working directory.
   * @returns accepted files and human-readable rejections.
   */
  async function collectRequested(requested, root) {
    const files = []
    const rejected = []
    for (const raw of requested) {
      const absolute = absolutePath(raw, root)
      let stat
      try {
        stat = await fsp.stat(absolute)
      } catch {
        rejected.push(`${raw}: not found`)
        continue
      }
      if (!stat.isFile()) {
        rejected.push(`${raw}: not a regular file`)
        continue
      }
      if (stat.size <= 0) {
        rejected.push(`${raw}: empty file`)
        continue
      }
      files.push({ path: absolute, name: path.basename(absolute), size: stat.size, mtimeMs: stat.mtimeMs })
    }
    return { files, rejected }
  }

  return {
    name: 'telegram',
    description: DESCRIPTION,
    parameters: PARAMETERS,
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }],
    },
    async execute(args, exec) {
      const action = typeof args?.action === 'string' ? args.action : ''
      if (action === 'status') {
        const lines = [await sender.statusText()]
        if (typeof routeStatus === 'function') lines.push(`Web settings route: ${routeStatus()}`)
        return lines.join('\n')
      }

      if (action === 'setup') {
        return runSetup({
          ctx,
          config,
          log,
          client,
          target,
          token: typeof args?.token === 'string' ? args.token : undefined,
          chatId: typeof args?.chatId === 'string' ? args.chatId : undefined,
        })
      }

      if (action === 'test') {
        const root = exec.agent === undefined ? undefined : resolveRoot(exec.agent.session)
        const label = root === undefined ? 'this session' : workspaceLabel(root)
        const chat = exec.agent === undefined ? undefined : resolveChatTitle(exec.agent.session)
        const sample = [
          `# ${escapeMd(label)}`,
          `*${escapeMd(chat ?? 'Chat')}*`,
          '',
          '**Delivery works.** This is how a report will look.',
          '',
          '| File | Size |',
          '|:-----|-----:|',
          '| `app-release.apk` | 34.2 MB |',
          '| `app-debug.apk` | 12.1 MB |',
          '',
          '> Quotes, **bold**, and `code` keep their formatting.',
        ].join('\n')
        const outcome = await sender.sendReport(sample, exec.signal)
        if (outcome.plainFallback) {
          return `Connected to "${label}", but Telegram rejected the formatting and a plain-text version was sent.`
        }
        return outcome.rich
          ? `A formatted test report, including a table, was sent to the Telegram chat for "${label}".`
          : `A test report was sent as flat formatted text for "${label}" because this Bot API server refused rich messages.`
      }

      if (action === 'send') {
        const requested = Array.isArray(args?.files)
          ? args.files.map(pathArgument).filter(entry => entry.length > 0)
          : []
        if (requested.length === 0) throw new Error('telegram send requires at least one file path in "files".')
        if (config.chatId.length === 0) throw new Error('No Telegram chat id is configured. Ask the user to run setup with their bot token.')
        const root = exec.agent === undefined ? process.cwd() : resolveRoot(exec.agent.session) ?? process.cwd()
        const { files, rejected } = await collectRequested(requested, root)
        const unique = await dropContentDuplicates(files, log)
        const sensitive = unique.filter(file => isSensitiveName(file.name)).map(file => file.name)
        if (unique.length === 0) {
          throw new Error(`No file could be sent. ${rejected.join('; ')}`)
        }
        const caption = typeof args?.caption === 'string' && args.caption.trim().length > 0
          ? args.caption.trim()
          : undefined
        const chat = exec.agent === undefined ? undefined : resolveChatTitle(exec.agent.session)
        const header = headerLine({ root, chat })
        await annotateVersions(unique, root)
        const report = await sender.sendFiles(unique, {
          captionPrefix: caption === undefined ? header : `${header}\n<i>${escapeHtml(caption)}</i>`,
          signal: exec.signal,
        })
        const lines = []
        if (report.sent.length > 0) {
          const described = report.sent.map(file => `${file.name} (${formatBytes(file.size)}${file.parts === undefined ? '' : `, ${file.parts} parts`})`)
          lines.push(`Sent ${report.sent.length} file${report.sent.length === 1 ? '' : 's'} to Telegram: ${described.join(', ')}.`)
        }
        if (report.failed.length > 0) {
          lines.push(`Failed: ${report.failed.map(entry => `${entry.file.name} (${entry.reason})`).join('; ')}.`)
        }
        const splitFiles = report.sent.filter(file => typeof file.parts === 'number')
        if (splitFiles.length > 0) {
          try {
            const blocks = splitFiles.map(file => [
              `• <code>${escapeHtml(file.name)}</code> — ${file.parts} parts`,
              `<code>cat ${escapeHtml(file.name)}.part* &gt; ${escapeHtml(file.name)}</code>`,
            ].join('\n'))
            await sender.sendText([
              '<b>Split delivery</b>',
              '<i>The file was larger than Telegram accepts in one message.</i>',
              ...blocks,
              'Run that in Termux on the phone or on a computer, then install the rebuilt file.',
            ].join('\n\n'), exec.signal)
            lines.push('A reassembly note was sent to the chat.')
          } catch (error) {
            lines.push(`The reassembly note failed (${error instanceof Error ? error.message : String(error)}).`)
          }
        }
        if (rejected.length > 0) lines.push(`Skipped: ${rejected.join('; ')}.`)
        if (sensitive.length > 0) lines.push(`Warning: ${sensitive.join(', ')} looks like a secret file; confirm with the user that it should leave this machine.`)
        return lines.join(' ')
      }

      throw new Error(`Unknown telegram action "${action}". Use status, setup, send, or test.`)
    },
  }
}
