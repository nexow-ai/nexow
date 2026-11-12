// The Community live stream's wire format and the pure rules around it.
//
// Migration 0197 has the database broadcast one `activity` message on the private
// `community:live` topic for every like, reaction, comment, new post, media upload and
// body edit on a PUBLIC post. Every message carries the post's full counter snapshot
// and a revision (`n.rev`, bumped by a trigger whenever any counter changes), so a
// client can apply counts as absolute values and simply ignore anything older than
// what it already shows — postgres_changes patches, RPC pages and broadcasts can
// arrive in any order and still converge.
//
// Everything here is pure (no Vue, no Supabase) so the parser, the rev guard and the
// animation budget are unit-testable on their own.

import type { ProfileFeedMedia } from '~/types/profileFeed'
import { graphemeCount } from '~/utils/community/chatEmoji'

export const LIVE_TOPIC = 'community:live'
export const LIVE_EVENT = 'activity'

export const LIVE_EVENT_TYPES = [
  'like',
  'unlike',
  'react',
  'unreact',
  'comment',
  'uncomment',
  'post',
  'media',
  'edit'
] as const

export type LiveEventType = (typeof LIVE_EVENT_TYPES)[number]

/** The counter snapshot every event carries (read after the count triggers ran). */
export interface LiveCounts {
  rev: number
  like: number
  comment: number
  view: number
  install: number
  /** reaction_total */
  rt: number
  /** reaction_counts, top 12 by count */
  rc: Record<string, number>
}

export interface LiveEvent {
  type: LiveEventType
  postId: string
  actorId: string
  /** Server time, epoch ms. */
  at: number
  emoji?: string
  commentId?: string
  kind?: string
  media?: ProfileFeedMedia[]
  body?: string | null
  counts: LiveCounts
  /** Set on the client (never parsed from the wire) when the viewer blocked the
   *  actor: counts still apply, but nothing animates, narrates or queues. */
  muted?: boolean
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MAX_EMOJI_KEYS = 24
const MAX_MEDIA = 20
const MAX_BODY = 20_000

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value)
}

function count(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null
  return Math.floor(value)
}

/**
 * A reaction must LOOK like one emoji before it is floated across every viewer's
 * screen: one grapheme, at most 24 code units (the column's own cap), and no ASCII
 * letters, whitespace or control characters. Keycaps (1️⃣) keep their digit, so
 * digits are allowed — letters are what turn a "reaction" into a message.
 */
export function isReactionEmoji(value: unknown): value is string {
  if (typeof value !== 'string' || !value || value.length > 24) return false
  // eslint-disable-next-line no-control-regex
  if (/[A-Za-z\s\u0000-\u001f\u007f]/.test(value)) return false
  return graphemeCount(value) === 1
}

function parseCounts(raw: unknown): LiveCounts | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const n = raw as Record<string, unknown>
  const rev = count(n.rev)
  const like = count(n.like)
  const comment = count(n.comment)
  const view = count(n.view)
  const install = count(n.install)
  const rt = count(n.rt)
  if (rev === null || like === null || comment === null || view === null || install === null || rt === null) {
    return null
  }
  const rc: Record<string, number> = {}
  if (n.rc && typeof n.rc === 'object' && !Array.isArray(n.rc)) {
    let keys = 0
    for (const [emoji, value] of Object.entries(n.rc as Record<string, unknown>)) {
      if (keys >= MAX_EMOJI_KEYS) break
      const c = count(value)
      if (c === null || c === 0 || !isReactionEmoji(emoji)) continue
      rc[emoji] = c
      keys += 1
    }
  }
  return { rev, like, comment, view, install, rt, rc }
}

function parseMediaRows(raw: unknown, postId: string): ProfileFeedMedia[] | null {
  if (!Array.isArray(raw) || raw.length > MAX_MEDIA) return null
  const rows: ProfileFeedMedia[] = []
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') return null
    const row = entry as Record<string, unknown>
    if (!isUuid(row.id) || typeof row.url !== 'string' || !row.url) return null
    if (row.post_id !== undefined && row.post_id !== postId) return null
    rows.push(row as unknown as ProfileFeedMedia)
  }
  return rows.sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
}

/**
 * Validate one broadcast payload. Null means "drop it": anything malformed, from a
 * future wire version, or carrying a field its type should not have. The topic is
 * private and SELECT-only (clients cannot send on it), so this is defence in depth
 * against a buggy trigger rather than against forgery.
 */
export function parseLiveEvent(raw: unknown): LiveEvent | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const p = raw as Record<string, unknown>
  if (p.v !== 1) return null
  if (typeof p.t !== 'string' || !(LIVE_EVENT_TYPES as readonly string[]).includes(p.t)) return null
  const type = p.t as LiveEventType
  if (!isUuid(p.p) || !isUuid(p.a)) return null
  const at = typeof p.at === 'number' && Number.isFinite(p.at) ? p.at : Date.now()
  const counts = parseCounts(p.n)
  if (!counts) return null

  const event: LiveEvent = { type, postId: p.p, actorId: p.a, at, counts }

  if (type === 'react' || type === 'unreact') {
    if (!isReactionEmoji(p.e)) return null
    event.emoji = p.e
  }
  if (type === 'comment' || type === 'uncomment') {
    if (!isUuid(p.c)) return null
    event.commentId = p.c
  }
  if (type === 'post') {
    event.kind = typeof p.k === 'string' && p.k.length <= 32 ? p.k : 'text'
  }
  if (type === 'media') {
    const media = parseMediaRows(p.m, p.p)
    if (!media) return null
    event.media = media
  }
  if (type === 'edit') {
    if (p.b !== null && typeof p.b !== 'string') return null
    if (typeof p.b === 'string' && p.b.length > MAX_BODY) return null
    event.body = p.b as string | null
  }
  return event
}

/** The counter columns a feed row / post card carries. The 0197 columns are
 *  optional: rows from an un-migrated database simply lack them. */
export interface CountedPost {
  like_count: number
  comment_count: number
  view_count: number
  install_count: number
  reaction_counts?: unknown
  reaction_total?: number | null
  counts_rev?: number | null
}

export function countsRevOf(post: Pick<CountedPost, 'counts_rev'>): number {
  return typeof post.counts_rev === 'number' && Number.isFinite(post.counts_rev) ? post.counts_rev : -1
}

/**
 * Apply a counter snapshot only when it is NEWER than what the post shows. Counts
 * can go down (unlike, unreact), so "upwards only" would be wrong — the revision is
 * the ordering. Returns whether anything was written.
 */
export function applyCountsIfNewer(post: CountedPost, counts: LiveCounts): boolean {
  if (counts.rev <= countsRevOf(post)) return false
  post.like_count = counts.like
  post.comment_count = counts.comment
  post.view_count = counts.view
  post.install_count = counts.install
  post.reaction_total = counts.rt
  post.reaction_counts = { ...counts.rc }
  post.counts_rev = counts.rev
  return true
}

/** A post's reaction_counts jsonb as a Map (empty for missing / malformed). */
export function reactionCountsMap(value: unknown): Map<string, number> {
  const out = new Map<string, number>()
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out
  for (const [emoji, raw] of Object.entries(value as Record<string, unknown>)) {
    const c = count(raw)
    if (c && c > 0) out.set(emoji, c)
  }
  return out
}

export interface AnimationGateOptions {
  perPostPerSec?: number
  globalPerSec?: number
}

/**
 * The on-screen budget for REMOTE bursts: a busy post can't fill the card with
 * emoji and a busy feed can't make the whole panel fizz. Rejected events still
 * update counts — only the flourish is skipped (the burst layer shows "×N").
 */
export function createAnimationGate(options: AnimationGateOptions = {}) {
  const perPost = options.perPostPerSec ?? 3
  const global = options.globalPerSec ?? 10
  const byPost = new Map<string, number[]>()
  let all: number[] = []

  return function allow(postId: string, now = Date.now()): boolean {
    const cutoff = now - 1000
    all = all.filter((t) => t > cutoff)
    const mine = (byPost.get(postId) ?? []).filter((t) => t > cutoff)
    if (all.length >= global || mine.length >= perPost) {
      if (mine.length) byPost.set(postId, mine)
      else byPost.delete(postId)
      return false
    }
    mine.push(now)
    all.push(now)
    byPost.set(postId, mine)
    // Bound the map: drop posts that have gone quiet.
    if (byPost.size > 200) {
      for (const [id, times] of byPost) {
        if (!times.some((t) => t > cutoff)) byPost.delete(id)
      }
    }
    return true
  }
}

/** A new post waiting behind the "N new posts" pill. */
export interface PendingPost {
  id: string
  authorId: string
  at: number
}

export const PENDING_CAP = 50

/** Add a pending post, newest first, deduped by id and capped. */
export function addPending(list: readonly PendingPost[], entry: PendingPost, cap = PENDING_CAP): PendingPost[] {
  if (list.some((p) => p.id === entry.id)) return list as PendingPost[]
  return [entry, ...list].slice(0, cap)
}

/** Drop pending entries that are already in (or were removed from) the feed. */
export function prunePending(list: readonly PendingPost[], drop: (id: string) => boolean): PendingPost[] {
  const next = list.filter((p) => !drop(p.id))
  return next.length === list.length ? (list as PendingPost[]) : next
}

/** Distinct pending authors, newest first — the faces on the pill. */
export function pendingAuthors(list: readonly PendingPost[], max = 3): string[] {
  const out: string[] = []
  for (const p of list) {
    if (!out.includes(p.authorId)) out.push(p.authorId)
    if (out.length >= max) break
  }
  return out
}

/** Push onto a newest-first ring buffer. */
export function pushRecent<T>(list: readonly T[], item: T, cap = 20): T[] {
  return [item, ...list].slice(0, cap)
}

/** The event types worth narrating in the live strip (unlikes etc. are noise). */
export const NARRATED_TYPES: ReadonlySet<LiveEventType> = new Set(['like', 'react', 'comment', 'post'])

/** People who did something visible in the last `windowMs`, newest first. */
export function activeActors(
  recent: readonly LiveEvent[],
  now = Date.now(),
  windowMs = 5 * 60_000,
  max = 3,
  exclude?: string | null
): string[] {
  const out: string[] = []
  for (const event of recent) {
    if (now - event.at > windowMs) continue
    if (!NARRATED_TYPES.has(event.type)) continue
    if (exclude && event.actorId === exclude) continue
    if (!out.includes(event.actorId)) out.push(event.actorId)
    if (out.length >= max) break
  }
  return out
}
