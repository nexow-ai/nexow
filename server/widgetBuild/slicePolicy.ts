// How a build is sliced and kept moving: the slice's clock and purse, the stall watchdog,
// the escalation policy, the note a resumed slice is told, and the build's user-facing
// messages. See server/utils/widgetBuildJobs.ts.

import { appendResumeNote, type ChatTurn } from '../../app/codegen/widgetToolLoop'
import { creditsFor, creditsPerOutputToken } from '../../app/codegen/credits'
import type { WidgetFile } from '../../app/widgets/files'
import type { TokenUsage } from '../../app/codegen/usage'
import { widgetBuildSliceMs } from '../utils/requestGuards'
import { BACKENDS_OFF_NOTE } from '../../app/codegen/backendPrompt'
import type { TurnTimings } from '../../app/codegen/turnTimings'
import { continueNote, noteTree } from '../../app/codegen/resumeNote'

/** A repaired tree is checked again, and that check may buy one more repair. Each is a few
 *  model calls at most (MAX_REPAIR_CALLS in the loop). */
export const BUILD_MAX_REPAIR_ROUNDS = 2

/** Where a turn's time went, in the Worker's logs: the speed tests read the wire record, and
 *  this is what shows it on real traffic. */
/** The turn's messages, told that a backend it writes could not run on this deployment. */
export function withBackendsOffNote<T extends ChatTurn>(messages: readonly T[]): T[] {
  return appendResumeNote(messages as never, BACKENDS_OFF_NOTE) as never
}

export function reportTurnTimings(jobId: string | null, timings: TurnTimings): void {
  console.info('[widget-build:timing]', JSON.stringify({ jobId, ...timings }))
}

/**
 * A build is NEVER failed for being long or for a step that keeps getting cut off. When
 * the same step is cut off again and again (no round completes across consecutive slices),
 * the resumed step ESCALATES instead: from this many idle slices on it runs with reasoning
 * off (more of the output budget for the files, a shorter step) and is told, more firmly
 * each time, to write in smaller pieces and delegate. The bound on a turn is the user's
 * credits and the builder's rounds (CHAT_MAX_ROUNDS) — not a clock and not a slice count.
 */
export const ESCALATE_AFTER_IDLE_SLICES = 2
/** A slice hands over once it has spent this fraction of its credit hold: the next slice
 *  reserves again, so a build of any size proceeds slice by slice within what the user can
 *  pay for, and no slice outspends its own hold. */
export const SLICE_SPEND_FRACTION = 0.85

/** @deprecated a build that runs long now CONTINUES in a new slice; kept for older rows. */
export const BUILD_TIMEOUT_MESSAGE =
  'this build did not finish inside the time limit — try asking for a smaller change'

/** What a build that ran out of OUTPUT budget tells the user. Separate from the
 *  timeout message because the remedy differs: the timeout may clear on a retry of a
 *  smaller request, whereas this one produced a module too long to finish writing —
 *  the answer is a smaller change or a bigger balance, never the same request again. */
export const BUILD_TRUNCATED_MESSAGE =
  'this build ran past the model\'s output limit and the half-written code was discarded — ask for a smaller change'

/**
 * The STALL watchdog of a slice: `touch()` on every sign of life (a token, a reasoning delta,
 * a tool or agent event); `onStall` fires once nothing has moved for `ms`. A long round that
 * keeps streaming is never stalled — only a stuck one is. `ms <= 0` disables it.
 */
export function createStallWatch(ms: number, onStall: () => void): { touch: () => void; stop: () => void } {
  if (ms <= 0) return { touch: () => {}, stop: () => {} }
  let last = Date.now()
  let fired = false
  const timer = setInterval(() => {
    if (fired || Date.now() - last < ms) return
    fired = true
    clearInterval(timer)
    onStall()
  }, Math.min(15_000, Math.max(1_000, Math.floor(ms / 4))))
  return {
    touch: () => { last = Date.now() },
    stop: () => clearInterval(timer)
  }
}

/**
 * A slice's clock and purse: hand over once it has run WIDGET_BUILD_SLICE_MS or spent
 * SLICE_SPEND_FRACTION of its credit hold, and tell the loop how much output the hold can
 * still pay for (clamping the build agents).
 */
/** Longest a build slice's hold is sized for: an attached slice past WIDGET_BUILD_SLICE_MS
 *  finishes the round it is in, and a round (a long write, then a team of build agents
 *  each boxed at 6 min) is bounded in practice well under this. */
const BUILD_HOLD_MAX_MS = 30 * 60_000
/** Margin past the slice's own bound before the reconcile sweep may release its hold. */
const BUILD_HOLD_MARGIN_SECONDS = 180

/**
 * How long a build slice's credit hold must live (CreditGateOptions.ttlSeconds). The
 * default 5-minute hold is shorter than a slice (8 min soft, 12 min backstop on the
 * sweep, longer while a tab is attached): the reconcile sweep released it mid-build and
 * `settle_credits` then charged nothing for the slice. `hardCapMs` is the slice's own
 * wall bound (WIDGET_BUILD_TIMEOUT_MS on the sweep, WIDGET_BUILD_ATTACHED_MAX_MS attached).
 */
export function buildHoldTtlSeconds(hardCapMs: number): number {
  return Math.ceil(Math.min(Math.max(0, hardCapMs), BUILD_HOLD_MAX_MS) / 1000) + BUILD_HOLD_MARGIN_SECONDS
}

export function createSliceBudget(opts: { startedAt: number; granted: number; model: string; sliceMs?: number }) {
  const sliceMs = opts.sliceMs ?? widgetBuildSliceMs()
  let credits = 0
  return {
    note(u: TokenUsage): void {
      credits += creditsFor(u, opts.model)
    },
    shouldYield(): boolean {
      if (Date.now() - opts.startedAt >= sliceMs) return true
      return opts.granted > 0 && credits >= SLICE_SPEND_FRACTION * opts.granted
    },
    outputLeft(): number {
      if (opts.granted <= 0) return Number.POSITIVE_INFINITY
      const perTok = creditsPerOutputToken(opts.model)
      return perTok > 0 ? Math.max(0, (opts.granted - credits) / perTok) : Number.POSITIVE_INFINITY
    },
    get credits(): number {
      return credits
    }
  }
}

/**
 * What a resumed slice is told when the previous one ended OUTSIDE a clean hand-over —
 * appended once to the conversation's last user message (see appendResumeNote). `idle` is
 * how many slices in a row this step has been cut off: the advice gets firmer each time,
 * because repeating the same oversized step is the only way a build could stall.
 */
export function resumeNoteFor(kind: 'cut' | 'truncated' | 'failed' | 'retry', files: readonly WidgetFile[] | null, idle = 1, detail?: string): string {
  // A FAILED attempt (an upstream error) or the user's Retry on a failed / stopped turn: the
  // same wording the in-browser loop uses (see ~/codegen/resumeNote).
  if (kind === 'failed' || kind === 'retry') return continueNote(kind, files, detail)
  const tree = noteTree(files)
  const escalation = idle >= ESCALATE_AFTER_IDLE_SLICES
    ? ` This same step has now been cut off ${idle} times. Change approach: keep every write_file under ~250 lines (write a file in parts — write_file the first part, then edit_file to append the rest), split the work into more modules, and hand whole modules to parallel build agents (run_agent role build) so no single step is large. Keep going until everything the user asked for exists — never drop features.`
    : ''
  if (kind === 'truncated') {
    return `[Build note: your last step was cut off at the model's output limit while writing, so it was discarded. Write smaller pieces: split big files into modules (lib/…), one write_file per module, or delegate modules to build agents. The files as they stand: ${tree}. Continue from here.${escalation}]`
  }
  return `[Build note: your last step was interrupted before it finished and was resumed by a fresh worker. Files written in that step are kept. The files as they stand: ${tree}. Check with list_files / read_file what is already done, don't redo finished work, and continue.${escalation}]`
}
