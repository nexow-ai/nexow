// Context accounting for a Copilot conversation — how much of the model's input
// budget the NEXT request will occupy, and which turns to fold into a summary when
// that gets close to the ceiling.
//
// Pure and DOM-free (mirrors copilotTabs / copilotSessions) so the composable, the
// composer badge and the tests all agree with no drift.
//
// Why this exists at all: buildHistory() re-sends the WHOLE transcript on every send —
// every user turn, every image, every assistant answer — so a long thread grows its own
// per-request cost without bound. The composer badge used to divide the session's
// CUMULATIVE token spend by the window, which is a different quantity entirely: each
// round re-counts the prefix it re-sent, so the number climbs quadratically and reads
// "full" while the actual prompt is still small. Thresholds hung off that fire at
// meaningless moments. What follows measures the prompt, not the spend.

import type { CopilotMessage } from './copilotTypes'

/** Chars per token, matching the server's credit-gate estimate (see estimateTokens in
 *  server/utils/billing/credits.ts) so the client and the gate size a request alike. */
export const CHARS_PER_TOKEN = 3.5

export function estimateTokens(chars: number): number {
  return Math.ceil(Math.max(0, chars) / CHARS_PER_TOKEN)
}

/** Approximate the tokens an Anthropic `messages` array will occupy. Serialising is
 *  deliberate: it counts base64 image payloads and inlined attachments, which are the
 *  two things that actually blow a Copilot thread up. */
export function estimateContextTokens(history: unknown[]): number {
  if (!history.length) return 0
  return estimateTokens(JSON.stringify(history).length)
}

/** Show the Compact affordance at this fill. */
export const COPILOT_COMPACT_WARN = 0.75

/** Compact automatically before the next send at this fill. */
export const COPILOT_COMPACT_AUTO = 0.95

/** Turns kept verbatim at the tail; everything older is summarised. Four is roughly
 *  the last two exchanges — enough for the model to keep answering follow-ups about
 *  what it just said without re-reading the summary. */
export const COPILOT_COMPACT_KEEP = 4

export function contextFillRatio(used: number, limit: number): number {
  if (!(limit > 0)) return 0
  return Math.min(1, Math.max(0, used) / limit)
}

export interface CompactionPlan {
  /** Older turns to fold into a summary. Empty when compaction would gain nothing. */
  drop: CopilotMessage[]
  /** Turns that stay verbatim, in order. */
  keep: CopilotMessage[]
}

/**
 * Split a transcript into the part to summarise and the part to keep.
 *
 * Rules, in order:
 *  - the cut starts at `keepRecent` from the end, then moves FORWARD to the next USER
 *    turn, so the kept part always begins with a question rather than a dangling
 *    answer. Moving forward means it can summarise one or two more messages than
 *    `keepRecent` suggests — never fewer, and never past the last user turn, so the
 *    most recent exchange (including anything still running, which by construction
 *    lives at the tail) is always kept verbatim;
 *  - fewer than two droppable messages is a no-op: a summary that replaces one turn
 *    costs an AI call to save nothing.
 *
 * A summary message produced by a previous compaction is an ordinary message here. It
 * sits at the head, so the next compaction folds it into the new summary rather than
 * accumulating a chain of them.
 */
export function planCompaction(
  messages: CopilotMessage[],
  keepRecent: number = COPILOT_COMPACT_KEEP
): CompactionPlan {
  const none: CompactionPlan = { drop: [], keep: messages }
  const tail = Math.max(1, keepRecent)
  if (messages.length <= tail + 1) return none

  let cut = messages.length - tail
  while (cut < messages.length && messages[cut]?.role !== 'user') cut++
  // No user turn in the tail window — nothing sensible to cut against.
  if (cut >= messages.length) return none
  if (cut < 2) return none

  return { drop: messages.slice(0, cut), keep: messages.slice(cut) }
}
