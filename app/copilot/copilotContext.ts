// Context accounting for a Copilot conversation — the Copilot's view of the shared
// rules in app/codegen/aiContext.ts, which the widget builder chat uses too.
//
// Kept as its own module (rather than importing the shared one everywhere) so the
// Copilot's call sites and tests keep reading in Copilot terms, and so a threshold can
// diverge here later without touching the builder. The estimator and the split rule are
// deliberately NOT re-implemented: both chats must fold at the same fill, by the same
// rule, or "the context is nearly full" means two different things in one app.
//
// Why this exists at all: buildHistory() re-sends the WHOLE transcript on every send —
// every user turn, every image, every assistant answer — so a long thread grows its own
// per-request cost without bound. The composer badge used to divide the session's
// CUMULATIVE token spend by the window, which is a different quantity entirely: each
// round re-counts the prefix it re-sent, so the number climbs quadratically and reads
// "full" while the actual prompt is still small. What follows measures the prompt.

import type { CopilotMessage } from './copilotTypes'
import {
  CONTEXT_COMPACT_AUTO,
  CONTEXT_COMPACT_KEEP,
  CONTEXT_COMPACT_OFFER,
  CONTEXT_COMPACT_WARN,
  planCompaction as planCompactionShared,
  type CompactionPlan
} from '~/codegen/aiContext'

export { CHARS_PER_TOKEN, contextFillRatio, estimateContextTokens, estimateTokens } from '~/codegen/aiContext'

/** Offer the Compact affordance at this fill. */
export const COPILOT_COMPACT_OFFER = CONTEXT_COMPACT_OFFER

/** Warn (the meter turns amber) at this fill. */
export const COPILOT_COMPACT_WARN = CONTEXT_COMPACT_WARN

/** Compact automatically before the next send at this fill. */
export const COPILOT_COMPACT_AUTO = CONTEXT_COMPACT_AUTO

/** Turns kept verbatim at the tail; everything older is summarised. */
export const COPILOT_COMPACT_KEEP = CONTEXT_COMPACT_KEEP

export type { CompactionPlan }

/** Split the transcript into the part to summarise and the part to keep — see
 *  planCompaction in ~/codegen/aiContext for the rules. */
export function planCompaction(
  messages: CopilotMessage[],
  keepRecent: number = COPILOT_COMPACT_KEEP
): CompactionPlan<CopilotMessage> {
  return planCompactionShared(messages, keepRecent)
}
