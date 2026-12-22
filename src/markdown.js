/**
 * Markdown → Telegram Bot API HTML.
 *
 * The Bot API accepts a small HTML subset (b, strong, i, em, u, ins, s, strike,
 * del, code, pre, blockquote, a, tg-spoiler) and requires `<`, `>` and `&` to be
 * entity-escaped. Everything here is built to stay inside that subset, and every
 * block is self-contained so a truncated message never carries an open tag.
 */

/** Telegram rejects text above 4096 characters after parsing. */
export const TELEGRAM_TEXT_LIMIT = 4096

/** Character budget kept for the whole message, leaving room for escapes. */
export const SAFE_LIMIT = 3900

/**
 * Escape the three characters Telegram requires in text.
 * @param text - raw text.
 * @returns escaped text.
 */
export function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

/**
 * Turn Telegram HTML back into the text a reader would see.
 * @param html - formatted text.
 * @returns plain text.
 */
export function stripHtml(html) {
  return String(html ?? '')
    .replace(/<[^>]*>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#(\d+);/g, (_match, code) => String.fromCodePoint(Number(code)))
    .replace(/&amp;/g, '&')
}

/**
 * Format the non-code part of one line.
 * @param raw - raw markdown fragment, not yet escaped.
 * @returns Telegram HTML.
 */
function formatText(raw) {
  // Reports are authored in Markdown, where a backslash escapes punctuation;
  // the Telegram form needs the literal character instead.
  const unescaped = String(raw).replace(/\\([\\`*_[\]()<>#+\-.!|~{}])/g, '$1')
  let text = escapeHtml(unescaped)
  text = text.replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/g, (_match, label, url) => {
    const href = url.replace(/"/g, '&quot;')
    return `<a href="${href}">${label}</a>`
  })
  text = text.replace(/\*\*([^\n]+?)\*\*/g, '<b>$1</b>')
  text = text.replace(/__([^\n]+?)__/g, '<b>$1</b>')
  text = text.replace(/~~([^\n]+?)~~/g, '<s>$1</s>')
  text = text.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<i>$2</i>')
  text = text.replace(/(^|[^_\w])_([^_\n]+)_/g, '$1<i>$2</i>')
  return text
}

/**
 * Format one line, keeping inline code verbatim.
 * @param line - raw markdown line.
 * @returns Telegram HTML.
 */
function inline(line) {
  const parts = []
  const pattern = /`([^`\n]+)`/g
  let last = 0
  let match
  while ((match = pattern.exec(line)) !== null) {
    if (match.index > last) parts.push(formatText(line.slice(last, match.index)))
    parts.push(`<code>${escapeHtml(match[1])}</code>`)
    last = pattern.lastIndex
  }
  if (last < line.length) parts.push(formatText(line.slice(last)))
  if (parts.length === 0) parts.push(formatText(line))
  return parts.join('')
}

/** Regex matching a fenced code block opening line. */
const FENCE_OPEN = /^\s*```(\S*)\s*$/

/** Regex matching a fenced code block closing line. */
const FENCE_CLOSE = /^\s*```\s*$/

/** Regex matching a blockquote line. */
const QUOTE = /^\s*>\s?(.*)$/

/** Regex matching an ATX heading. */
const HEADING = /^\s{0,3}(#{1,6})\s+(.*)$/

/** Regex matching a thematic break. */
const RULE = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/

/** Regex matching a bullet list item. */
const BULLET = /^(\s*)[-*+]\s+(.*)$/

/** Regex matching a table row. */
const TABLE_ROW = /^\s*\|.*\|\s*$/

/**
 * Build one block, remembering how to rebuild it when it must be shortened.
 * @param kind - block kind.
 * @param head - opening markup.
 * @param body - escaped body, or already-formatted html for `line`.
 * @param tail - closing markup.
 * @returns the block record.
 */
function block(kind, head, body, tail) {
  return { kind, head, body, tail, html: `${head}${body}${tail}` }
}

/**
 * Render markdown into the Telegram HTML subset.
 * @param markdown - source text.
 * @param options - `limit` caps the returned html length.
 * @returns the formatted html and whether it was shortened.
 */
export function toTelegramHtml(markdown, options = {}) {
  const limit = options.limit ?? SAFE_LIMIT
  const lines = String(markdown ?? '').replace(/\r\n?/g, '\n').split('\n')
  const blocks = []
  let index = 0

  while (index < lines.length) {
    const line = lines[index]

    const fence = FENCE_OPEN.exec(line)
    if (fence !== null) {
      const language = (fence[1] ?? '').toLowerCase().replace(/[^a-z0-9+#._-]/g, '')
      const body = []
      index += 1
      while (index < lines.length && !FENCE_CLOSE.test(lines[index])) {
        body.push(lines[index])
        index += 1
      }
      if (index < lines.length) index += 1
      const head = language.length > 0 ? `<pre><code class="language-${language}">` : '<pre>'
      const tail = language.length > 0 ? '</code></pre>' : '</pre>'
      blocks.push(block('code', head, escapeHtml(body.join('\n')), tail))
      continue
    }

    if (QUOTE.test(line)) {
      const body = []
      while (index < lines.length) {
        const quoted = QUOTE.exec(lines[index])
        if (quoted === null) break
        body.push(inline(quoted[1]))
        index += 1
      }
      blocks.push(block('quote', '<blockquote>', body.join('\n'), '</blockquote>'))
      continue
    }

    if (TABLE_ROW.test(line)) {
      const body = []
      while (index < lines.length && TABLE_ROW.test(lines[index])) {
        body.push(lines[index])
        index += 1
      }
      blocks.push(block('code', '<pre>', escapeHtml(body.join('\n')), '</pre>'))
      continue
    }

    index += 1
    if (line.trim().length === 0) {
      blocks.push({ kind: 'blank', html: '', body: '', head: '', tail: '' })
      continue
    }
    const heading = HEADING.exec(line)
    if (heading !== null && heading[2].trim().length > 0) {
      blocks.push(block('line', '<b>', inline(heading[2].trim()), '</b>'))
      continue
    }
    if (RULE.test(line)) {
      blocks.push(block('line', '', '──────────', ''))
      continue
    }
    const bullet = BULLET.exec(line)
    if (bullet !== null) {
      blocks.push(block('line', `${bullet[1]}• `, inline(bullet[2]), ''))
      continue
    }
    blocks.push(block('line', '', inline(line), ''))
  }

  // Trim leading and trailing blank blocks.
  while (blocks.length > 0 && blocks[0].kind === 'blank') blocks.shift()
  while (blocks.length > 0 && blocks[blocks.length - 1].kind === 'blank') blocks.pop()

  const out = []
  let length = 0
  let truncated = false
  for (const item of blocks) {
    const separator = out.length > 0 && !(item.kind === 'blank' && out[out.length - 1] === '') ? 1 : 0
    const next = length + separator + item.html.length
    if (next > limit) {
      truncated = true
      break
    }
    out.push(item.html)
    length = next
  }

  // A single oversized block still has to produce something useful. Cutting
  // formatted markup would leave an open tag, so a line degrades to its plain
  // text and a code or quote block keeps its wrapper closed.
  if (out.length === 0 && blocks.length > 0) {
    const first = blocks[0]
    const room = Math.max(32, limit - 2)
    if (first.kind === 'line') {
      out.push(`${escapeHtml(stripHtml(first.html)).slice(0, room)}…`)
    } else {
      const roomInner = Math.max(16, room - first.head.length - first.tail.length)
      out.push(`${first.head}${first.body.slice(0, roomInner)}${first.tail}…`)
    }
    truncated = true
  } else if (truncated && out.length > 0) {
    out[out.length - 1] = `${out[out.length - 1]}…`
  }

  return { html: out.join('\n'), truncated }
}
