/**
 * Report bodies.
 *
 * A report is composed as GitHub-Flavored Markdown so a rich message can render
 * real headings, lists, and tables. The same text feeds the flat-HTML fallback,
 * where the converter degrades the table to an aligned monospace block.
 */
import { formatBytes, workspaceLabel } from './format.js'
import { escapeHtml } from './markdown.js'

/**
 * Characters that would otherwise start Markdown emphasis, code, a link, or HTML.
 * Dashes, dots, and pipes are left alone: they are only special at the start of a
 * line, which plain labels never are.
 */
const MD_SPECIAL = /([\\`*_[\]<>])/g

/** Longest answer carried into a rich message (limits allow 32768). */
const RICH_ANSWER_LIMIT = 12000

/**
 * Escape plain text so it renders literally in Markdown.
 * @param text - raw text.
 * @returns escaped text.
 */
export function escapeMd(text) {
  return String(text ?? '').replace(MD_SPECIAL, '\\$1')
}

/**
 * Inline code that survives a backtick in the value.
 * @param text - raw text.
 * @returns a backtick-quoted token.
 */
function code(text) {
  const value = String(text ?? '').replace(/`/g, '\\`')
  return `\`${value}\``
}

/**
 * First line of every notification, in the flat-HTML form used by captions.
 * @param options - workspace root and chat title.
 * @returns formatted header.
 */
export function headerLine(options) {
  const { root, chat } = options
  const chatName = typeof chat === 'string' && chat.trim().length > 0 ? chat.trim() : 'Chat'
  return `<b>${escapeHtml(workspaceLabel(root))}</b> · ${escapeHtml(chatName)}`
}

/**
 * Cut text to a character budget on a word or line boundary.
 * @param text - source text.
 * @param limit - maximum characters.
 * @returns the shortened text.
 */
function clip(text, limit) {
  const value = typeof text === 'string' ? text.trim() : ''
  if (value.length <= limit) return value
  const slice = value.slice(0, limit)
  const boundary = Math.max(slice.lastIndexOf('\n'), slice.lastIndexOf(' '))
  return `${boundary > limit * 0.6 ? slice.slice(0, boundary) : slice}…`
}

/**
 * Build the Markdown body of one report.
 * @param options - mode (`short` or `long`), workspace, chat, turn, files, answer.
 * @returns the report text.
 */
export function buildReport(options) {
  const { root, chat, turn, files, answer, found } = options
  const title = `# ${escapeMd(workspaceLabel(root))}`
  const chatName = typeof chat === 'string' && chat.trim().length > 0 ? chat.trim() : 'Chat'
  const subtitle = `*${escapeMd(chatName)}*${typeof turn === 'number' ? ` · turn ${turn}` : ''}`
  const lines = [title, subtitle]

  if (files.length === 0) {
    lines.push('', '**Task finished**')
  } else {
    lines.push('', `**Files (${files.length})**`)
    for (const file of files) lines.push(`- ${code(file.name)} · ${formatBytes(file.size)}`)
    if (typeof found === 'number' && found > files.length) {
      lines.push(`- _${found - files.length} more not sent (per-turn limit)_`)
    }
  }

  const prose = clip(typeof answer === 'string' ? answer : '', RICH_ANSWER_LIMIT)
  if (prose.length > 0) {
    lines.push('', '## Answer', '', prose)
  }
  return lines.join('\n')
}
