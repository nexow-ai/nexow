// The live checkpoint of a running widget build — widget_build_jobs.progress (0168).
//
// A build that runs detached (the tab closed; the widgets:build sweep took it) or on
// another device used to be a bare spinner until the settled turn landed in user_docs.
// The executors now write the turn's TRANSCRIPT (the same rows a connected tab renders)
// onto the job row as it grows, throttled, so any device looking at the widget shows
// what the agent is doing. Mirrors copilot_runs.progress. Pure: the route and the sweep
// hand in the recorder's array and a writer; nothing here touches the database.

import { capTurnEvents, type WidgetTurnEvent } from '../../app/codegen/turnEvents'
import type { TurnTimings } from '../../app/codegen/turnTimings'

/** The checkpoint's shape — exactly what the client reads off the active-job refetch. */
export interface WidgetBuildProgress {
  events: WidgetTurnEvent[]
  /** When this checkpoint was taken (epoch ms). */
  at: number
  /** Where the turn's time has gone so far. */
  timings?: TurnTimings
}

/** How often a text/thinking delta may trigger a checkpoint write. */
export const PROGRESS_THROTTLE_MS = 1_500

export interface ProgressPump {
  /** The recorder changed. `structural` = a tool/agent/todo/usage row (flush now); otherwise
   *  a text or thinking delta (flush at most every PROGRESS_THROTTLE_MS). */
  note: (structural: boolean) => void
  /** Write what is pending now (the final checkpoint before the turn settles). */
  flush: () => Promise<void>
  /** No further writes — the job is done, errored, or cancelled. */
  stop: () => void
}

/**
 * Throttle checkpoint writes off a live recorder: one write in flight at a time, deltas
 * coalesced to PROGRESS_THROTTLE_MS, structural rows written as soon as the current
 * write (if any) lands. Fire-and-forget by design — a checkpoint must never slow the
 * stream it describes.
 */
export function createProgressPump(opts: {
  events: () => WidgetTurnEvent[]
  push: (progress: WidgetBuildProgress) => Promise<void>
  timings?: () => TurnTimings
  throttleMs?: number
  now?: () => number
}): ProgressPump {
  const throttle = opts.throttleMs ?? PROGRESS_THROTTLE_MS
  const now = opts.now ?? (() => Date.now())
  let stopped = false
  let dirty = false
  let inflight: Promise<void> | null = null
  let lastWrite = 0
  let timer: ReturnType<typeof setTimeout> | null = null

  const write = (): Promise<void> => {
    if (stopped) return Promise.resolve()
    if (inflight) {
      dirty = true
      return inflight
    }
    dirty = false
    lastWrite = now()
    const snapshot: WidgetBuildProgress = { events: capTurnEvents(opts.events()), at: lastWrite, ...(opts.timings ? { timings: opts.timings() } : {}) }
    inflight = opts.push(snapshot)
      .catch(() => {})
      .then(() => {
        inflight = null
        // A change landed while this write was out: carry it in one more write.
        if (dirty && !stopped) return write()
      })
    return inflight
  }

  const schedule = (delayMs: number) => {
    if (timer) return
    timer = setTimeout(() => {
      timer = null
      void write()
    }, Math.max(0, delayMs))
  }

  return {
    note(structural) {
      if (stopped) return
      if (structural) {
        if (timer) { clearTimeout(timer); timer = null }
        void write()
        return
      }
      dirty = true
      schedule(throttle - (now() - lastWrite))
    },
    async flush() {
      if (stopped) return
      if (timer) { clearTimeout(timer); timer = null }
      await write()
      if (inflight) await inflight
    },
    stop() {
      stopped = true
      if (timer) { clearTimeout(timer); timer = null }
    }
  }
}

