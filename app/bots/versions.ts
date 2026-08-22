// A BOT'S COMMIT HISTORY.
//
// Bots had none. A bot was one mutable row: every edit — a form save, an AI regeneration,
// a change of cadence — overwrote `spec`/`schedule`/`delivery` in place, so the previous
// configuration ceased to exist the moment it was replaced. A widget has kept an immutable,
// attributable version list since the beginning; a bot RUNS UNATTENDED ON A SCHEDULE, which
// makes "what did it look like when it did that?" a sharper question for a bot than for a
// widget, and it was unanswerable.
//
// This is that list. A version is a snapshot of the bot's source document (see ~/bots/source)
// plus the stamp of who committed it and what produced it.
//
// ── WHY THE SHAPE IS THE WIDGET'S ──
// `BotVersion` is deliberately structurally identical to `WidgetVersion` (id / prompt / code /
// createdAt / parentId / usage / provenance). Not laziness: the version RAIL, the timeline UI
// that draws a widget's history, is a pure function of that shape, and matching it is what
// lets a bot's history be drawn by the same component — which is the whole point of the two
// features looking alike. `code` therefore holds the serialized `bot.json`, and every reader
// that treats a version's `code` as opaque text works unchanged.
//
// The one thing NOT carried over is publish/ancestry (~/widgets/history). A bot's published
// artifact is its spec with the private parts stripped (marketplace/botAssets) and it has
// never carried commit metadata, so an installed bot has no ancestors to draw. When it does,
// `PublicCommit` is already the right type and the rail already renders it.

import { hashWidgetCode } from '~/widgets/db/codeHash'
import type { TokenUsage } from '~/codegen/usage'

/** How a bot version came to exist. Same vocabulary as a widget's, minus 'import'
 *  (installing a bot creates a fresh row; it does not materialise a history). */
export type BotVersionOrigin = 'ai' | 'manual' | 'amend'

export interface BotVersionProvenance {
  origin: BotVersionOrigin
  /** The account that committed it. Absent when signed out — which cannot currently
   *  happen for a bot (they are cloud rows behind an auth wall) but is honest if it does. */
  authorId?: string
  /** Username AS IT WAS at commit time — denormalized so a later rename never rewrites
   *  the record of who committed what. */
  authorUsername?: string
  /** Model + AI mode that produced it, for `origin: 'ai'`. */
  model?: string
  mode?: 'platform' | 'private'
  /** Content hash of `code`. Detects tampering, and recognizes two copies of the same
   *  configuration as the same configuration even though their version ids differ. */
  codeHash?: string
}

export interface BotVersion {
  id: string
  /** What was asked for. An AI turn's message, or a label for a hand edit. */
  prompt: string
  /** The serialized bot source document — `bot.json` (see ~/bots/source). Named `code`
   *  to match WidgetVersion so the shared history UI can read either. */
  code: string
  createdAt: number
  parentId?: string
  /** Tokens the AI turn that produced it spent. Absent on hand edits. */
  usage?: TokenUsage
  provenance?: BotVersionProvenance
}

/** Content hash of a bot document's text. The widget hasher, used unchanged: it is a
 *  string hash with no widget-specific behaviour, and sharing it means a hash means the
 *  same thing everywhere in the app. */
export function hashBotSource(code: string): string {
  return hashWidgetCode(code)
}

/** Does this version's source still match the hash stamped on it? True when there is no
 *  hash (versions committed before provenance existed are not "tampered"). */
export function botSourceMatchesHash(code: string, codeHash?: string): boolean {
  if (!codeHash) return true
  return hashBotSource(code) === codeHash
}

/**
 * How many versions of one bot are kept.
 *
 * A bot document is small — a few hundred bytes — so this is far more generous than a
 * widget's prune budget, and a bot iterated all day still fits well inside it. It exists
 * so a chat loop cannot grow one bot's history without bound.
 */
export const MAX_BOT_VERSIONS = 200

/** Rows arrive newest-first from the database (that is the order the rail wants). This is
 *  the ordering every reader goes through, so a caller never has to remember which way a
 *  particular query sorted. */
export function newestFirst(versions: readonly BotVersion[]): BotVersion[] {
  return [...versions].sort((a, b) => b.createdAt - a.createdAt)
}

/** The version a bot is currently running, or null. Falls back to the newest commit when
 *  the pointer names a version that is gone: a row whose `active_version` outlived its
 *  version (pruned, or deleted on another device) must still render SOMETHING true, and
 *  "the latest" is the only defensible answer. */
export function activeBotVersion(
  versions: readonly BotVersion[],
  activeId: string | null | undefined
): BotVersion | null {
  if (!versions.length) return null
  const found = activeId ? versions.find((v) => v.id === activeId) : undefined
  return found ?? newestFirst(versions)[0] ?? null
}
