/** Small formatting helpers for Telegram messages. */
import path from 'node:path'

/**
 * Human-readable byte size.
 * @param bytes - non-negative byte count.
 * @returns a short label such as `4.2 MB`.
 */
export function formatBytes(bytes) {
  const value = typeof bytes === 'number' && Number.isFinite(bytes) ? Math.max(0, bytes) : 0
  if (value < 1024) return `${value} B`
  const units = ['KB', 'MB', 'GB']
  let size = value / 1024
  let unit = 0
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024
    unit += 1
  }
  const rounded = size >= 10 ? Math.round(size) : Math.round(size * 10) / 10
  return `${rounded} ${units[unit]}`
}

/**
 * A short label naming the workspace a session works in.
 * @param root - absolute workspace path.
 * @returns the last path segment, or the whole path when there is none.
 */
export function workspaceLabel(root) {
  if (typeof root !== 'string' || root.length === 0) return 'workspace'
  const base = path.basename(root)
  return base.length > 0 ? base : root
}
