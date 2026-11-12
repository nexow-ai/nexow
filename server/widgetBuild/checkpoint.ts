// A durable build's checkpoint: the loop state of a fresh turn, recognizing and assembling
// a checkpoint, and writing it onto the job payload (pgSafe). See server/utils/widgetBuildJobs.ts.

import type { Json } from '~/types/database.types'
import { BUILD_AGENT_ROUND_BUDGET, SUBAGENT_ROUND_BUDGET, type LoopCheckpoint } from '../../app/codegen/widgetToolLoop'
import { capTurnEvents, type WidgetTurnEvent } from '../../app/codegen/turnEvents'
import { buildAgentRoundBudget, type TeamMode } from '../../app/codegen/teamMode'
import { pgSafe } from '../../app/sync/pgSafe'
import type { BuildCheckpoint, Db, WidgetBuildPayload } from './types'

/** The loop state of a turn with no completed round: its history alone, plus `note`. */
export function freshLoopCheckpoint(maxRounds: number, probedUrls: readonly string[], note?: string, team?: TeamMode): LoopCheckpoint {
  return {
    v: 1, tail: [], rounds: 0, roundNo: 0, budget: maxRounds + 1 + SUBAGENT_ROUND_BUDGET, buildBudget: team === undefined ? BUILD_AGENT_ROUND_BUDGET : buildAgentRoundBudget(team),
    spawned: 0, spawnedBuild: 0, lastTodos: null, lastTurnText: '', probed: [...probedUrls], thoughtBefore: false,
    ...(note ? { note } : {})
  }
}

/** A checkpoint write that did not land. A slice that cannot save where it got to must not
 *  hand over as if it had: the next slice would resume from an OLDER checkpoint and redo — and
 *  re-bill — everything since, again and again (the loop a single NUL character once caused).
 *  Thrown instead, so the caller retries it as a failure, which MAX_ATTEMPTS bounds. */
export class CheckpointWriteError extends Error {
  constructor(jobId: string) {
    super(`could not save the build's progress (job ${jobId})`)
    this.name = 'CheckpointWriteError'
  }
}

export function isBuildCheckpoint(v: unknown): v is BuildCheckpoint {
  if (!v || typeof v !== 'object') return false
  const c = v as Partial<BuildCheckpoint>
  return c.v === 1 && Array.isArray(c.events) && typeof c.startedAt === 'number' && typeof c.slices === 'number'
}

/** Assemble a checkpoint (events capped like a stored message's, so it stays small). */
export function makeBuildCheckpoint(args: Omit<BuildCheckpoint, 'v' | 'at' | 'events'> & { events: readonly WidgetTurnEvent[] }): BuildCheckpoint {
  return { v: 1, ...args, events: capTurnEvents(args.events), at: Date.now() }
}

/**
 * Write checkpoints onto the job payload: one write in flight, the LATEST pending one
 * written next (an older checkpoint is never written after a newer one), flushable before
 * a hand-over. A failed mid-slice write leaves the previous checkpoint; `flush()` says
 * whether the newest one landed, because a hand-over must never rest on a stale one.
 *
 * Every write goes through pgSafe: jsonb refuses a NUL or a lone surrogate, and one such
 * character anywhere in the tail (a binary body a probe returned, say) used to fail EVERY
 * later write of the build — silently — so each slice resumed from the last checkpoint that
 * had landed and redid, and re-billed, all the work since.
 */
export function createCheckpointWriter(db: Db, jobId: string, payload: WidgetBuildPayload) {
  let pending: BuildCheckpoint | null = null
  let inflight: Promise<void> | null = null
  let last: BuildCheckpoint | null = isBuildCheckpoint(payload.resume) ? payload.resume : null
  // Did the most recent write land? (No write yet: nothing is stale.)
  let landed = true
  const write = (): Promise<void> => {
    if (inflight || !pending) return inflight ?? Promise.resolve()
    const cp = pending
    pending = null
    inflight = (async () => {
      try {
        const { error } = await db
          .from('widget_build_jobs')
          .update({ payload: pgSafe({ ...payload, resume: cp }) as unknown as Json })
          .eq('id', jobId)
        if (error) {
          landed = false
          console.error('[widget-build] checkpoint write failed', jobId, error.message)
        } else {
          landed = true
          last = cp
        }
      } catch (err) {
        landed = false
        console.error('[widget-build] checkpoint write failed', jobId, err)
      }
    })().then(() => {
      inflight = null
      if (pending) return write()
    })
    return inflight
  }
  return {
    save(cp: BuildCheckpoint): void {
      pending = cp
      void write()
    },
    /** Write everything pending; resolves whether the NEWEST checkpoint is on the row. */
    async flush(): Promise<boolean> {
      while (inflight || pending) await (inflight ?? write())
      return landed
    },
    /** The newest checkpoint known to be on the row (or handed in with the payload). */
    latest(): BuildCheckpoint | null {
      return pending ?? last
    }
  }
}
