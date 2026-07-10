/** How long after publishing a post remains editable by its owner. */
export const POST_EDIT_WINDOW_MS = 60 * 60 * 1000

export function postEditRemainingMs(createdAt: string, now = Date.now()): number {
  const created = Date.parse(createdAt)
  if (Number.isNaN(created)) return 0
  return Math.max(0, POST_EDIT_WINDOW_MS - (now - created))
}

export function isPostEditable(createdAt: string, now = Date.now()): boolean {
  return postEditRemainingMs(createdAt, now) > 0
}

/** Compact countdown label for tooltips ("45m", "1h"). */
export function formatPostEditRemaining(ms: number): string {
  const totalMins = Math.ceil(ms / 60_000)
  if (totalMins >= 60) return '1h'
  if (totalMins <= 0) return '0m'
  return `${totalMins}m`
}
