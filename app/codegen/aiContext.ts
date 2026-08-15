// How full an AI conversation's next request is, and which turns to fold away when
// that approaches the ceiling. Shared by the Copilot panel and the widget builder chat
// — both re-send their whole transcript on every turn, so both grow their own per-request
// cost without bound, and they must agree on when that becomes a problem.
//
// Pure and DOM-free (no Vue, no SDK, no message type of either feature): the split rule
// takes anything with a `role`, so each caller keeps its own message shape.
//
// A note on what this measures. It is the size of the PROMPT — what the next request
// will carry — not what the conversation has spent. Those diverge fast: each round
// re-sends and re-counts the prefix before it, so cumulative spend climbs quadratically
// against a prompt that may still be small. A budget meter driven by spend reads "full"
// while there is plenty of room, and any threshold hung off it fires at a meaningless
// moment. Measure the request.

/** Chars per token. Matches the server's credit-gate estimate (`estimateTokens` in
 *  server/utils/billing/credits.ts) so the client and the gate size a request alike. */
export const CHARS_PER_TOKEN = 3.5

export function estimateTokens(chars: number): number {
  return Math.ceil(Math.max(0, chars) / CHARS_PER_TOKEN)
}

/** Approximate the tokens an Anthropic `messages` array will occupy. Serialising is
 *  deliberate: it counts base64 media and inlined attachments, which are the two things
 *  that actually blow a thread up. */
export function estimateContextTokens(history: unknown[]): number {
  if (!history.length) return 0
  return estimateTokens(JSON.stringify(history).length)
}

/**
 * Offer the Compact affordance at this fill.
 *
 * Deliberately far below the warning level: folding is a normal thing to want, not an
 * emergency measure, and a control that only appears once a conversation is nearly full
 * arrives after the expensive turns have already been paid for. A quarter of the budget
 * is roughly where a thread stops being trivially cheap to re-send.
 */
export const CONTEXT_COMPACT_OFFER = 0.25

/** Warn (the meter turns amber) at this fill. Distinct from OFFER on purpose — the
 *  button showing up must not be dressed as a problem. */
export const CONTEXT_COMPACT_WARN = 0.75

/** Compact automatically before the next send at this fill. */
export const CONTEXT_COMPACT_AUTO = 0.95

/** Turns kept verbatim at the tail; everything older is summarised. Four is roughly the
 *  last two exchanges — enough to keep answering follow-ups about what was just said
 *  without reading the summary back. */
export const CONTEXT_COMPACT_KEEP = 4

export function contextFillRatio(used: number, limit: number): number {
  if (!(limit > 0)) return 0
  return Math.min(1, Math.max(0, used) / limit)
}

export interface CompactionPlan<T> {
  /** Older turns to fold into a summary. Empty when compaction would gain nothing. */
  drop: T[]
  /** Turns that stay verbatim, in order. */
  keep: T[]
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
 * A summary produced by an earlier compaction is an ordinary message here. It sits at
 * the head, so the next compaction folds it into the new summary rather than
 * accumulating a chain of them.
 */
export function planCompaction<T extends { role: 'user' | 'assistant' }>(
  messages: T[],
  keepRecent: number = CONTEXT_COMPACT_KEEP
): CompactionPlan<T> {
  const none: CompactionPlan<T> = { drop: [], keep: messages }
  const tail = Math.max(1, keepRecent)
  if (messages.length <= tail + 1) return none

  let cut = messages.length - tail
  while (cut < messages.length && messages[cut]?.role !== 'user') cut++
  // No user turn in the tail window — nothing sensible to cut against.
  if (cut >= messages.length) return none
  if (cut < 2) return none

  return { drop: messages.slice(0, cut), keep: messages.slice(cut) }
}
