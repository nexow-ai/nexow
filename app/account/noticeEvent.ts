// The NOTICE row: its shape, its caps and the pure builder that sanitizes one.
//
// Split out of noticeDb.ts so the cloud driver can build identical rows without
// importing the store back (the same reason widgets/db/prune.ts exists) — and so the
// shape imports cleanly into node tests with no IndexedDB in sight.

import type { NotifyLevel } from '~/utils/notify'

/**
 * What KIND of thing the platform said. The level (info/success/warn/error) says how loud
 * a notice was; the kind says what it was ABOUT, which is what makes the history
 * chartable — "3 achievements and 2 alerts this week" is a sentence about the account,
 * "5 info toasts" is not.
 *
 * Unknown kinds are tolerated at the storage layer (see isNoticeEvent): a build that
 * meets a kind it doesn't know keeps the row rather than dropping account history.
 */
export type NoticeKind =
  /** A badge or medal unlock — the milestone rows the achievements chart is built from. */
  | 'achievement'
  /** Plans, credit offers, upgrade nudges: something the platform is offering. */
  | 'promo'
  /** A product tip (the periodic tip toasts). */
  | 'tip'
  /** Needs attention but nothing failed — quota nearly spent, a key about to expire. */
  | 'alert'
  /** Something failed. */
  | 'error'
  /** Anything else the platform surfaced (the default). */
  | 'system'

export const NOTICE_KINDS: readonly NoticeKind[] = [
  'achievement',
  'promo',
  'tip',
  'alert',
  'error',
  'system'
] as const

export interface NoticeEvent {
  id: string
  /** Epoch ms when the platform surfaced it. */
  at: number
  level: NotifyLevel
  kind: NoticeKind
  /** Which subsystem spoke ('reputation', 'tips', 'credits', 'sync', 'app', …). Free-form
   *  so a new feature can tag its notices without a schema change; used for grouping. */
  source: string
  title: string
  description?: string
  /** Small structured payload for drill-down (badge id, tier, amount). Scalars only —
   *  this rides a jsonb column and must survive a JSON round-trip. */
  meta?: Record<string, string | number | boolean>
}

/** What a caller passes to record one. `at` is injectable so a migration can keep the
 *  original timestamps instead of re-dating the account's whole past to now. */
export type NoticeInput = Omit<NoticeEvent, 'id' | 'at'> & { at?: number }

/**
 * Rows are ~200 bytes, so 1000 is well under a megabyte while covering years of normal
 * use — deliberately deeper than the 200-entry localStorage log this replaces, because a
 * chart of the account's history is only as long as what we kept.
 */
export const MAX_NOTICE_EVENTS = 1000
/** Titles/descriptions are display text, not an archive of an error dump. */
const MAX_TITLE_CHARS = 200
const MAX_DESCRIPTION_CHARS = 500

function truncate(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max)}…` : value
}

/** Strip a caller's meta down to what jsonb carries losslessly. */
function plainMeta(meta: NoticeEvent['meta']): NoticeEvent['meta'] | undefined {
  if (!meta) return undefined
  const out: Record<string, string | number | boolean> = {}
  for (const [k, v] of Object.entries(meta)) {
    if (typeof v === 'string') out[k] = truncate(v, MAX_TITLE_CHARS)
    else if (typeof v === 'boolean') out[k] = v
    else if (typeof v === 'number' && Number.isFinite(v)) out[k] = v
  }
  return Object.keys(out).length ? out : undefined
}

/** Build the stored row from a caller's input. Used by BOTH drivers so a notice is
 *  capped and sanitized identically in cloud and privacy mode. */
export function buildNoticeEvent(input: NoticeInput, id: string, now: number): NoticeEvent {
  const meta = plainMeta(input.meta)
  return {
    id,
    at: input.at ?? now,
    level: input.level,
    kind: input.kind,
    source: input.source,
    title: truncate(input.title, MAX_TITLE_CHARS),
    ...(input.description ? { description: truncate(input.description, MAX_DESCRIPTION_CHARS) } : {}),
    ...(meta ? { meta } : {})
  }
}

/** Is this a row we can render? Tolerates unknown kinds (forward compat) but requires
 *  the fields every consumer reads. */
export function isNoticeEvent(value: unknown): value is NoticeEvent {
  const e = value as Partial<NoticeEvent> | null
  return !!e && typeof e === 'object'
    && typeof e.id === 'string'
    && typeof e.at === 'number'
    && typeof e.title === 'string'
    && typeof e.level === 'string'
    && typeof e.kind === 'string'
    && typeof e.source === 'string'
}
