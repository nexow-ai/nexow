// Compact "how long ago" labels: now / 5m / 3h / 2d, then a plain date.
//
// Nine surfaces had each grown their own copy of this ladder (Messages ×3,
// YouInbox, Notifications, CommentNode, PostCard, ActivityTile, Notices) and
// they had already drifted — some localised the fallback date, some didn't;
// one dropped the days rung entirely. The differences that were real are the
// options below; everything else is now shared.
//
// `now` is a parameter rather than a Date.now() call so a ticking clock can
// drive the label (see useRelativeTime) and tests can pin the instant.

export interface RelativeTimeOptions {
  /** Label for "less than a minute ago" — each surface owns its i18n key. */
  now: string
  /** BCP-47 tag for the fallback date; omitted means the runtime default. */
  locale?: string
  /** 'hour' falls back to a date after 24h; 'day' (default) shows 1d–6d first. */
  coarsest?: 'hour' | 'day'
}

export function formatRelativeTime(
  value: string | number | null | undefined,
  nowMs: number,
  options: RelativeTimeOptions
): string {
  if (value == null || value === '') return ''
  const then = typeof value === 'number' ? value : Date.parse(value)
  if (Number.isNaN(then)) return ''

  const secs = Math.max(0, Math.round((nowMs - then) / 1000))
  if (secs < 60) return options.now
  const mins = Math.floor(secs / 60)
  if (mins < 60) return `${mins}m`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours}h`
  if (options.coarsest !== 'hour') {
    const days = Math.floor(hours / 24)
    if (days < 7) return `${days}d`
  }
  return new Date(then).toLocaleDateString(options.locale)
}

/**
 * The other direction: how long UNTIL something. Coarse on purpose — a countdown
 * to a scheduled run is a reassurance ("4m 30s"), not a stopwatch.
 *
 * @param ms       milliseconds remaining, or null when nothing is scheduled
 * @param dueLabel what to say once the moment has passed (i18n'd by the caller)
 */
export function formatCountdown(ms: number | null, dueLabel: string): string {
  if (ms === null) return '—'
  if (ms <= 0) return dueLabel
  const s = Math.round(ms / 1000)
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  if (h > 0) return `${h}h ${m}m`
  if (m > 0) return `${m}m ${String(sec).padStart(2, '0')}s`
  return `${sec}s`
}
