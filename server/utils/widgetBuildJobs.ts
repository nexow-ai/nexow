// Durable background widget builds — the server half of the widget creator chat.
//
// Every platform-mode chat build turn is recorded as a widget_build_jobs row before
// the response streams (see api/widgets/generate.post.ts). When the browser stays
// connected, the client commits the result exactly as before and the job just flips
// to 'done'. When the browser DISCONNECTS mid-run (tab closed, laptop shut), the
// route requeues the job instead of losing the work, and the widgets:build sweep
// (server/tasks/widgets/build.ts) re-runs the full agentic turn here — detached from
// any client — then persists the outcome straight into the user's replicated
// user_docs widget record. The replicator on each signed-in device picks the row up
// and the built widget simply appears, chat transcript included.
//
// The runner deliberately mirrors the CLIENT turn pipeline (useWidgetAI.chat →
// useWidgetChat.send → useWidgetVersions.commitGeneratedCode → setWidgetChat): same
// tool loop, same sanitizer, same options parsing, same version/chat shapes, same
// pruning caps — so a record written here is indistinguishable from one written by
// a connected client.

import { createLaneStops } from '~/crew/crewStops'
import Anthropic from '@anthropic-ai/sdk'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database, Json } from '~/types/database.types'
import type { WidgetChatAction, WidgetChatMessage, WidgetRecord, WidgetVersion } from '~/widgets/db'
import { WIDGET_CHAT_SYSTEM, buildVerifierLint, parseAssistantOptions } from '../../app/codegen/widgetPrompt'
import {
  BUILD_AGENT_ROUND_BUDGET,
  CHAT_MAX_ROUNDS,
  CHAT_SLICE_ROUNDS,
  LoopYield,
  appendResumeNote,
  runWidgetToolLoop,
  SUBAGENT_ROUND_BUDGET,
  WIDGET_CHAT_TOOLS,
  WEB_SEARCH_TOOL,
  type ChatTurn,
  type LoopCheckpoint
} from '../../app/codegen/widgetToolLoop'
import { boundToolInput, capTurnEvents, createTurnRecorder, type ToolCallContext, type ToolExecution, type WidgetTurnEvent } from '../../app/codegen/turnEvents'
import { TOOL_RESULT_WIRE_CHARS, toolInputLabel, type ActivityEvent } from '../../app/codegen/activity'
import { CodegenOutputTruncatedError, creditsFor, creditsPerOutputToken } from '../../app/codegen/credits'
import { createProgressPump, type WidgetBuildProgress } from './widgetBuildProgress'
import { sanitizeCode, sanitizeTree } from '../../app/codegen/sanitize'
import {
  formatProbeFailure,
  formatProbeResult,
  probeRequestFrom,
  unprobedHttpUrls,
  unprobedTreeWarning,
  writeWidgetToolResult
} from '../../app/codegen/probe'
import { openHttpFetch } from './openHttp'
import { changeMeta, createRepoDraft, isRepoTool } from '../../app/codegen/repoDraft'
import { withHeadAssets } from '../../app/widgets/assets'
import { ENTRY_PATH, commitFields, entryCode, scannableCode, versionFiles, type WidgetFile } from '../../app/widgets/files'
import {
  CODEGEN_MAX_TOKENS,
  DEFAULT_CODEGEN_MODEL,
  buildJobReasoning,
  codegenMinOutputTokens,
  isCodegenModel,
  turnModel
} from '../../app/codegen/config'
import { addUsage, totalTokens, zeroUsage, type TokenUsage } from '../../app/codegen/usage'
import { newId } from '../../app/widgets/db/prune'
import { WIDGET_CHILD_SEP } from '../../app/sync/docTypes'
import { loadServerDoc } from './connectionDocs'
import { loadServerPublicApiDirectory } from './publicApiDirectory'
import { formatApiSearchResults, searchPublicApis } from '../../app/codegen/publicApiSearch'
import { openCreditGateForUser, estimateTokens, type CreditGate } from './billing/credits'
import { WIDGET_BUILD_TIMEOUT_MS, buildEffortOverride, buildModelOverride, buildPlannerEnabled, chatInputChars, widgetBuildSliceMs, widgetBuildStallMs } from './requestGuards'
import { preflightBackend } from './widgetApps/preflight'
import { finishBuildOnline } from './widgetApps/finishBuild'
import { chooseEngine } from './widgetApps/engine'
import { BACKENDS_OFF_NOTE } from '../../app/codegen/backendPrompt'
import { resolveCommitLineage } from '../../app/widgets/lineage'
import { hashWidgetFiles } from '../../app/widgets/db/codeHash'
import { isGreenfieldTree } from '../../app/codegen/turnPlanner'
import { buildAgentRoundBudget, parseTeamMode, teamReserveOutputTokens, type TeamMode } from '../../app/codegen/teamMode'
import { createTurnTimer, type TurnTimings } from '../../app/codegen/turnTimings'
import type { WidgetApiSpec } from '~/widgets/apiSpec'
import { headHasTitle, nameUnnamedWidget } from './widgetAutoTitle'
import { pushBuiltCommit, repoPushFor, type BuiltCommitPush } from './widgetRepoPush'
import { BROWSER_TOOL_TIMEOUT_RESULT } from '~/codegen/replTool'
import { pollLaneStops } from './crewLaneStops'
import { pgSafe } from '../../app/sync/pgSafe'
import { continueNote, noteTree } from '../../app/codegen/resumeNote'

type Db = SupabaseClient<Database>
type JobRow = Database['public']['Tables']['widget_build_jobs']['Row']

/** The full chat request, stored on the job so a detached re-run needs nothing from
 *  the client. Mirrors the generate route's chat-mode body. */
export interface WidgetBuildPayload {
  /** The conversation as sent; the current turn carries content blocks when the
   *  user attached files, so a detached re-run still sees the same screenshot. */
  messages: ChatTurn[]
  docIndex?: { id: string; name: string; paths: string[] }[]
  fast?: boolean
  deep?: boolean
  webSearch?: boolean
  model?: string
  /** 'fast' for a fast-mode turn — re-run on the same fast model and billed the same way. */
  speed?: 'fast'
  /** The composer's Turbo button for this turn: 'solo' (one agent) or 'turbo' (a parallel
   *  team). Every slice and retry runs under the same rules. Absent on older rows. */
  team?: TeamMode
  /** Ledger label (the raw user message, capped). */
  label?: string
  /** The raw user message of this turn, uncapped — becomes the version prompt and
   *  (if the client's send-time persist never flushed) the user chat turn. */
  userText?: string
  /** The turn's idempotency key, carried so a detached re-run stamps the same value and
   *  a second rescue recognizes the turn as already persisted. */
  turnId?: string | null
  /** Plan mode: the re-run refuses the write tools too. */
  plan?: boolean
  /** The turn came from the mobile app (it sent `turn`): it thinks at APP_BUILD_EFFORT.
   *  Web turns never set it. */
  app?: boolean
  /** Legacy: rows written by the old "lighter retry after a timeout" path run without
   *  thinking (see buildJobReasoning). A build that runs long now continues instead. */
  lite?: boolean
  /** Files the user @-mentioned (already inlined in `messages`; kept for the record). */
  mentionedFiles?: string[]
  /** Started by a Copilot crew lane: no planned team for this build. Eight lanes that
   *  each fanned their widget out to a team of six would put ~50 streams in one Worker;
   *  the crew already is the parallelism. */
  solo?: boolean
  /** Where the turn stands after its last completed round — set by every slice, read by
   *  the next one (see BuildCheckpoint). Absent until the first round completes. */
  resume?: BuildCheckpoint
}

/**
 * A durable build's progress, as a later slice resumes it.
 *
 * Written onto the job's payload after every completed round (the payload already is
 * "everything a detached re-run needs"; a checkpoint is exactly that), so whichever worker
 * runs the next slice — the widgets:build sweep, the tab driving /jobs/:id/continue, the
 * route after a reconnect — starts from the last round instead of from scratch.
 */
export interface BuildCheckpoint {
  v: 1
  /** The tool loop's own state; null when no round of this turn has completed yet. */
  loop: LoopCheckpoint | null
  /** The repo draft as it stands — null when the turn has not changed a file. */
  files: WidgetFile[] | null
  /** The turn's timeline so far (capped as a message's is). */
  events: WidgetTurnEvent[]
  /** What every slice so far has spent — the turn's displayed / recorded usage. Each slice
   *  bills its OWN spend through its own credit gate; this is never billed again. */
  usage: TokenUsage
  thinking: string
  outChars: number
  /** When the turn began (the settled message's duration spans every slice). */
  startedAt: number
  /** Slices that ran to a hand-over so far. */
  slices: number
  /** Consecutive slices that ended without completing a round (a step that never fits). */
  idle: number
  /** Consecutive slices that ended in a CUT-OFF (backstop, stall, output cap) — whether or not
   *  an earlier round of them completed. A slice that completes a short round and is then cut
   *  on the same big step, again and again, never goes `idle`; this is what catches it. */
  cuts?: number
  probedUrls: string[]
  probeWarned: boolean
  /** The API the model declared this turn (write_api_spec): saved with the turn's result. */
  apiSpec?: WidgetApiSpec
  /** The attempt that wrote this checkpoint FAILED (an upstream error, a checkpoint that
   *  would not land) — or the user pressed Retry on a failed / stopped turn. The next slice
   *  marks its timeline as a retry; the next checkpoint drops it. The work before the failure
   *  (`loop`, `files`, `events`, `usage`) is all kept: a retry continues, it never restarts. */
  failure?: { message: string; at: number }
  /** When this checkpoint was written. */
  at: number
}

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

const MAX_DOC_CHARS = 16000

/**
 * The job lease. Short, and RENEWED by a heartbeat (startLeaseHeartbeat) for as long as a
 * worker is demonstrably alive — the route and every runner beat it. A live run is never
 * double-claimed, and a worker that dies (evicted, a deploy, a CPU limit) has its turn
 * rescued from the last checkpoint within a few minutes rather than after a whole slice.
 */
export const BUILD_LEASE_MS = 3 * 60_000
/** How often a live run renews its lease. */
export const BUILD_HEARTBEAT_MS = 45_000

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

/** Insert the job row for a starting chat build turn ('running', route-held lease). */
export async function createBuildJob(
  db: Db,
  input: {
    userId: string
    widgetId: string
    payload: WidgetBuildPayload
    turnId?: string | null
    /** Set when the turn was sent on someone else's live shared screen: the job
     *  belongs to the sender (their widget, their thread) but is billed to the
     *  session owner. Without it a rescued build would bill the guest — who may
     *  have no credits at all — and die at the gate instead of finishing. */
    payerId?: string | null
    collabSessionId?: string | null
  }
): Promise<string | null> {
  const { data, error } = await db
    .from('widget_build_jobs')
    .insert({
      user_id: input.userId,
      widget_id: input.widgetId,
      status: 'running',
      payload: pgSafe(input.payload) as unknown as Json,
      // The turn's idempotency key: lets the client cancel BY TURN (it does not know the
      // job id) and lets the persist path recognize a turn it already recorded.
      turn_id: input.turnId ?? null,
      payer_id: input.payerId ?? null,
      collab_session_id: input.collabSessionId ?? null,
      // Never null on a row this code runs: the lease heartbeat and the phase writes filter
      // on `phase` to stay off PARKED rows, and SQL's NULL <> 'x' would exclude a null one.
      phase: 'starting',
      lease_until: new Date(Date.now() + BUILD_LEASE_MS).toISOString()
    })
    .select('id')
    .single()
  if (error) {
    // The turn's slot is taken by a BYOK PRESENCE MARKER for the same turn (a client that
    // decided "private" before its AI mode had settled — see useWidgetAI.chat). This request
    // is the real, platform build: adopt the row instead of running without durability.
    if (error.code === '23505' && input.turnId) {
      const { data: adopted, error: adoptError } = await db
        .from('widget_build_jobs')
        .update({
          byok: false,
          status: 'running',
          phase: 'starting',
          payload: pgSafe(input.payload) as unknown as Json,
          payer_id: input.payerId ?? null,
          collab_session_id: input.collabSessionId ?? null,
          lease_until: new Date(Date.now() + BUILD_LEASE_MS).toISOString()
        })
        .eq('user_id', input.userId)
        .eq('turn_id', input.turnId)
        .eq('byok', true)
        .is('cancelled_at', null)
        .select('id')
      if (!adoptError && adopted?.length) return adopted[0]!.id
    }
    // Job bookkeeping is durability, not correctness: a jobs-table outage must not
    // block a generation the user is watching. Log loudly and degrade.
    console.error('[widget-build] job insert failed', error)
    return null
  }
  return data?.id ?? null
}

export async function markJobDone(db: Db, jobId: string, versionId?: string | null): Promise<void> {
  const { error } = await db
    .from('widget_build_jobs')
    .update({ status: 'done', phase: 'done', error: null, lease_until: null, version_id: versionId ?? null })
    .eq('id', jobId)
  if (error) console.error('[widget-build] mark done failed', jobId, error)
}

export async function markJobError(db: Db, jobId: string, message: string): Promise<void> {
  const { error } = await db
    .from('widget_build_jobs')
    .update({ status: 'error', phase: 'error', error: pgSafe(message.slice(0, 500)), lease_until: null })
    .eq('id', jobId)
  if (error) console.error('[widget-build] mark error failed', jobId, error)
}

/**
 * Client went away mid-run: hand the job to the sweep for a detached re-run.
 *
 * A stream cancel cannot distinguish an intentional Stop from a dead connection, so this
 * must NOT requeue a turn the user cancelled — doing so re-ran the build, re-charged the
 * credit gate, and resurrected a turn the client had already retracted from the thread.
 * The client marks the turn 'cancelled' (cancel_widget_build) before aborting; the status
 * filter below is what makes that stick, because 'cancelled' is terminal.
 */
export async function requeueJob(db: Db, jobId: string): Promise<void> {
  const { error } = await db
    .from('widget_build_jobs')
    .update({ status: 'queued', lease_until: null })
    .eq('id', jobId)
    // Never requeue a job that already settled (done/error/cancelled raced the disconnect).
    .eq('status', 'running')
    .is('cancelled_at', null)
  if (error) console.error('[widget-build] requeue failed', jobId, error)
}

/**
 * PARKED rows. A turn waiting for its next slice (or for a retry after a failed one) is NOT
 * put back to 'queued': it stays 'running' on a far-future lease, with its phase saying why.
 *
 * The reason is every deployment that shares this database. Only production runs the
 * widgets:build cron, and until it runs THIS code it claims what the old code claims —
 * 'queued' rows and 'running' rows whose lease expired — and re-runs them from scratch under
 * the old 300 s limit, which is exactly the "did not finish inside the time limit" failure
 * this design exists to end. A parked row matches neither, so old code leaves it alone; the
 * new sweep, the continue route and the tab's driver claim it BY PHASE (see claimBuildJob).
 */
export const PARKED_PHASES = ['continuing', 'retrying'] as const
export type ParkedPhase = (typeof PARKED_PHASES)[number]
/** How long a parked row's lease reads as live to old code: far past any real wait. */
export const PARKED_LEASE_MS = 30 * 24 * 60 * 60_000

export function isParkedPhase(phase: string | null | undefined): phase is ParkedPhase {
  return phase === 'continuing' || phase === 'retrying'
}

/** Park a live slice's row for its next claimant. Resolves true when parked (the row was
 *  still running and not cancelled — a Stop always wins). */
async function parkJob(db: Db, jobId: string, phase: ParkedPhase, extra: { attempts?: number } = {}): Promise<boolean> {
  const { data, error } = await db
    .from('widget_build_jobs')
    .update({ status: 'running', phase, lease_until: new Date(Date.now() + PARKED_LEASE_MS).toISOString(), ...extra })
    .eq('id', jobId)
    // As requeueJob: never revive a turn that settled or was cancelled meanwhile.
    .eq('status', 'running')
    .is('cancelled_at', null)
    .select('id')
  if (error) console.error('[widget-build] park failed', jobId, phase, error)
  return !error && !!data?.length
}

/**
 * Hand a turn to its NEXT SLICE: parked with phase 'continuing' and the checkpoint already
 * on the payload. Not an attempt — `attempts` meters FAILURES (MAX_ATTEMPTS), and a long
 * build that hands over ten times has not failed ten times.
 */
export function requeueContinuation(db: Db, jobId: string, opts: { progressed?: boolean } = {}): Promise<boolean> {
  // A slice that COMPLETED a round moved the build forward, so the failures before it are
  // behind it: `attempts` counts failures in a row. Without the reset, a long build that hit
  // three unrelated transient errors an hour apart was failed while it was still progressing.
  return parkJob(db, jobId, 'continuing', opts.progressed ? { attempts: 0 } : {})
}

/** A slice FAILED (an upstream error): parked for a retry, which does count as an attempt;
 *  the checkpoint stays, so the retry resumes from the last completed round. */
export function parkForRetry(db: Db, jobId: string): Promise<boolean> {
  return parkJob(db, jobId, 'retrying')
}

/** Is this row due for a claim right now — waiting (queued or parked), or abandoned by a
 *  worker whose lease ran out? */
export function isDueBuildJob(row: { status: string; phase?: string | null; lease_until?: string | null }, nowIso: string): boolean {
  if (row.status === 'queued') return true
  if (row.status !== 'running') return false
  return isParkedPhase(row.phase) || (!!row.lease_until && row.lease_until < nowIso)
}

/**
 * Claim a due row for one slice — the sweep, the continue route and nothing else take a job
 * this way. Optimistic: the UPDATE re-asserts the exact branch that made the row due (its
 * status, its parked phase, or its expired lease), so of two claimants only one matches.
 * A continuation costs no attempt; anything else does. Resolves the claimed attempt count,
 * or null when someone else got there first.
 */
export async function claimBuildJob(
  db: Db,
  row: { id: string; status: string; phase?: string | null; attempts: number; payload?: unknown; lease_until?: string | null },
  nowIso: string
): Promise<{ attempts: number } | null> {
  const parked = row.status === 'running' && isParkedPhase(row.phase)
  const q = db
    .from('widget_build_jobs')
    .update({
      status: 'running',
      phase: 'resumed',
      attempts: row.attempts + (isContinuation(row) ? 0 : 1),
      lease_until: new Date(Date.now() + BUILD_LEASE_MS).toISOString()
    })
    .eq('id', row.id)
    .is('cancelled_at', null)
  // NO `.or()` on an UPDATE (PostgREST rejects logic trees there) — plain filters per branch.
  const branch = row.status === 'queued'
    ? q.eq('status', 'queued')
    : parked
      ? q.eq('status', 'running').eq('phase', row.phase as string)
      : q.eq('status', 'running').lt('lease_until', nowIso)
  const { data, error } = await branch.select('id, attempts')
  if (error || !data?.length) return null
  return { attempts: data[0]!.attempts }
}

/** Is this row a turn that handed over to a next slice (claim it without an attempt)?
 *  The phase is what tells a hand-over from a failure requeued with its checkpoint still
 *  on the payload — that one IS an attempt, or a slice that always throws would retry
 *  forever. */
export function isContinuation(row: { payload?: unknown; phase?: string | null }): boolean {
  if (row.phase !== 'continuing') return false
  const resume = (row.payload as { resume?: unknown } | null | undefined)?.resume
  return isBuildCheckpoint(resume)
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

/** Renew the job lease while a run is alive. Returns the stop function. */
export function startLeaseHeartbeat(db: Db, jobId: string): () => void {
  const timer = setInterval(() => {
    void db
      .from('widget_build_jobs')
      .update({ lease_until: new Date(Date.now() + BUILD_LEASE_MS).toISOString() })
      .eq('id', jobId)
      .eq('status', 'running')
      // A beat landing after the row was PARKED must not shorten its lease back to minutes —
      // that would hand it to old sweep code once it lapsed.
      .neq('phase', 'continuing')
      .neq('phase', 'retrying')
      .then(({ error }) => {
        if (error) console.warn('[widget-build] lease renewal failed', jobId, error.message)
      })
  }, BUILD_HEARTBEAT_MS)
  return () => clearInterval(timer)
}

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

/** Mark a turn cancelled from server code (the route's own cancel path can also reach
 *  this when it already knows the client asked to stop). Terminal — the sweep skips it. */
export async function markJobCancelled(db: Db, jobId: string): Promise<void> {
  const { error } = await db
    .from('widget_build_jobs')
    .update({ status: 'cancelled', cancelled_at: new Date().toISOString(), lease_until: null })
    .eq('id', jobId)
    .in('status', ['queued', 'running'])
  if (error) console.error('[widget-build] mark cancelled failed', jobId, error)
}

/** Has this job been cancelled while we were streaming? Read right before a requeue, so a
 *  Stop that arrives during the run still wins the race against the disconnect handler. */
export async function jobWasCancelled(db: Db, jobId: string): Promise<boolean> {
  const { data, error } = await db
    .from('widget_build_jobs')
    .select('status, cancelled_at')
    .eq('id', jobId)
    .maybeSingle()
  if (error) return false
  return data?.status === 'cancelled' || !!data?.cancelled_at
}

/** Best-effort live transcript checkpoint for cross-device / detached progress. Never throws. */
export async function pushProgress(db: Db, jobId: string, progress: WidgetBuildProgress): Promise<void> {
  try {
    const { error } = await db
      .from('widget_build_jobs')
      .update({ progress: pgSafe(progress) as unknown as Json })
      .eq('id', jobId)
    if (error) console.warn('[widget-build] progress update failed', jobId, error.message)
  } catch (err) {
    console.warn('[widget-build] progress update failed', jobId, err)
  }
}

/** Best-effort live phase for cross-device progress (fire-and-forget). */
function pushPhase(db: Db, jobId: string, phase: string): void {
  void db
    .from('widget_build_jobs')
    .update({ phase })
    .eq('id', jobId)
    // A late write must never un-park a row (its phase is what makes it claimable).
    .neq('phase', 'continuing')
    .neq('phase', 'retrying')
    .then(({ error }) => {
      if (error) console.warn('[widget-build] phase update failed', jobId, error.message)
    })
}

/**
 * Read the user's replicated widget record, ASSEMBLED from the three collections a
 * widget is stored as: the 'widget' head, one 'widget-version' doc per version and one
 * 'widget-chat' doc per message (see WIDGET_CHILD_SEP in app/sync/docTypes).
 *
 * Returns undefined when absent, null when TOMBSTONED (widget was deleted).
 *
 * Pre-split heads still carry `versions`/`chat` inline; those are used as a fallback,
 * exactly as the client's assembleRecord does, so this server keeps working against
 * accounts that have not been touched since the split.
 */
export async function readWidgetDoc(db: Db, userId: string, widgetId: string): Promise<WidgetRecord | undefined | null> {
  const childPrefix = `${widgetId}${WIDGET_CHILD_SEP}`
  const [head, children] = await Promise.all([
    db
      .from('user_docs')
      .select('data, deleted')
      .eq('user_id', userId)
      .eq('collection', 'widget')
      .eq('doc_id', widgetId)
      .maybeSingle(),
    db
      .from('user_docs')
      .select('collection, doc_id, data, deleted')
      .eq('user_id', userId)
      .in('collection', ['widget-version', 'widget-chat'])
      .like('doc_id', `${childPrefix}%`)
  ])
  if (head.error) throw new Error(`widget doc read failed: ${head.error.message}`)
  if (children.error) throw new Error(`widget child docs read failed: ${children.error.message}`)
  if (head.data?.deleted) return null

  const inline = (head.data?.data ?? undefined) as WidgetRecord | undefined
  const versions: WidgetVersion[] = []
  const chat: { seq: number, message: WidgetChatMessage }[] = []
  for (const row of children.data ?? []) {
    if (row.deleted) continue
    if (row.collection === 'widget-version') {
      const v = (row.data as { version?: WidgetVersion } | null)?.version
      if (v) versions.push(v)
    } else {
      const d = row.data as { seq?: number, message?: WidgetChatMessage } | null
      if (d?.message) chat.push({ seq: Number(d.seq ?? 0), message: d.message })
    }
  }
  if (!head.data && !versions.length && !chat.length) return undefined

  versions.sort((a, b) => a.createdAt - b.createdAt)
  chat.sort((a, b) => a.seq - b.seq)
  const mergedChat = chat.length ? chat.map((c) => c.message) : (inline?.chat ?? [])
  return {
    ...(inline ?? { widgetId, versions: [], activeVersionId: null }),
    widgetId,
    versions: versions.length ? versions : (inline?.versions ?? []),
    activeVersionId: inline?.activeVersionId ?? null,
    ...(mergedChat.length ? { chat: mergedChat } : {})
  }
}

/** How many chat messages the widget already has, so appended messages get the next
 *  `seq` values (thread order is carried explicitly — message ids are uuids). */
function nextChatSeq(record: WidgetRecord): number {
  return (record.chat ?? []).length
}

/**
 * Persist a detached build outcome into the replicated widget record: append the
 * version (when the turn built one), ensure the user turn exists (the client's
 * send-time persist usually flushed it, but a fast close can outrun the outbox),
 * and append the settled assistant message. Written with a server origin so every
 * device's replicator treats it as a foreign change and pulls it.
 */
export async function persistBuildResult(
  db: Db,
  args: {
    userId: string
    widgetId: string
    userText: string
    text: string
    code: string | null
    files?: WidgetFile[] | null
    thinking: string
    actions: WidgetChatAction[]
    /** The turn's timeline, as the transcript renders it (see ~/codegen/turnEvents). */
    events?: WidgetTurnEvent[]
    usage: TokenUsage | null
    durationMs: number
    /** Model that produced this turn, for the usage event. */
    model?: string
    /** The turn's idempotency key. When the stored thread already contains a message
     *  stamped with it, this turn was already persisted and nothing is appended. */
    turnId?: string | null
    /** The API the model declared this turn: stored on the head with the turn. */
    apiSpec?: WidgetApiSpec | null
  }
): Promise<{ versionId: string | null, needsTitle?: boolean, lineageId?: string | null, repoPush?: BuiltCommitPush | null }> {
  const existing = await readWidgetDoc(db, args.userId, args.widgetId)
  if (existing === null) throw new Error('widget was deleted')
  const record: WidgetRecord = existing
    ? structuredClone(existing)
    : { widgetId: args.widgetId, versions: [], activeVersionId: null }

  // IDEMPOTENCY. A rescue of a run that actually SUCCEEDED used to append a second
  // identical version and a second assistant reply, and charge again: the attached run
  // could complete while markJobDone failed (its error was only logged) or while cancel()
  // never fired (silent TCP death, device sleep), leaving the row 'running' until its
  // lease expired and the sweep re-ran the whole turn. De-duping "only the user turn" was
  // not enough, because the give-away is the ASSISTANT side. The turn id makes it explicit.
  //
  // `!m.retryable` matters: the client stamps a failed/interrupted turn's own stub
  // assistant message with the SAME turnId and `retryable: true` before it can know a
  // detached rescue is still in flight (see useWidgetChat.ts's send() catch racing
  // useWidgetBuildJobs' async mirror refresh). Treating that stub as "already persisted"
  // silently discarded the real, successful rescue result underneath it — the job still
  // flipped to 'done', but nothing durable ever got the real answer. No genuinely-settled
  // turn (ask-only or built, with or without lint warnings) ever sets `retryable`, so this
  // stays a clean discriminator between "really done" and "a client gave up on this turn."
  if (args.turnId) {
    const already = (record.chat ?? []).some(
      (m) => m.turnId === args.turnId && m.role === 'assistant' && !m.retryable
    )
    if (already) {
      const built = (record.chat ?? []).find((m) => m.turnId === args.turnId && m.versionId)
      return { versionId: built?.versionId ?? null }
    }
  }

  const writes: { collection: string, doc_id: string, data: Json }[] = []

  // Version append — ONE new 'widget-version' doc; no other version is rewritten, so a
  // concurrent append from a device cannot be clobbered by this one (or vice versa).
  let version: WidgetVersion | null = null
  if (args.code) {
    // HEAD WINS for file pointers (~/widgets/assets): the build's tree is a snapshot of the
    // version it started from, so without this a file the user uploaded, edited or removed
    // while the build ran — or a pointer an MCP client's whole-tree write fabricated — would
    // land in the commit. A tree with no pointers on either side passes through untouched.
    const headVersion = record.versions.find((v) => v.id === record.activeVersionId)
    const resultTree = withHeadAssets(
      versionFiles(commitFields({ code: args.code, files: args.files ?? undefined })),
      headVersion ? versionFiles(headVersion) : null
    )
    // Same helper the three client drivers use, so a version written by a rescued
    // background build is indistinguishable from one a connected client wrote.
    const fields = commitFields({ files: resultTree })
    version = {
      id: newId(),
      prompt: args.userText || '(chat edit)',
      ...fields,
      createdAt: Date.now(),
      parentId: record.activeVersionId ?? undefined,
      usage: args.usage ?? undefined
    }
    // Stamped as a client's commit stamps them. A deploy needs the lineage, and a widget whose
    // first version came from a background build otherwise never gets one: the Deploy button
    // and every API publish then refuse a widget that plainly exists.
    version.provenance = { origin: 'ai', mode: 'platform', authorId: args.userId, ...(args.model ? { model: args.model } : {}), codeHash: hashWidgetFiles(versionFiles(fields)) }
    record.lineage = resolveCommitLineage(record, version, newId)
    record.activeVersionId = version.id
    writes.push({
      collection: 'widget-version',
      doc_id: `${args.widgetId}${WIDGET_CHILD_SEP}${version.id}`,
      data: { widgetId: args.widgetId, version } as unknown as Json
    })
  }

  // Thread append — mirrors useWidgetChat.send's settled patch + persist, as per-message
  // docs so two writers append instead of overwriting.
  let seq = nextChatSeq(record)
  const chatDoc = (message: WidgetChatMessage) => {
    writes.push({
      collection: 'widget-chat',
      doc_id: `${args.widgetId}${WIDGET_CHILD_SEP}${message.id}`,
      data: { widgetId: args.widgetId, seq: seq++, message } as unknown as Json
    })
  }

  // Was "is the LAST message this user turn" — safe only while a rescue only ever ran
  // against a thread still ending on the user turn. Now that the idempotency check above
  // can see past a poisoned retryable stub, that stub (an assistant message) can be the
  // last one, so the old check would re-append a duplicate user turn underneath it. Scan
  // by turnId instead wherever we have one; keep the old positional check as the fallback
  // for the (theoretical) turnId-less caller.
  const hasUserTurn = args.turnId
    ? (record.chat ?? []).some((m) => m.turnId === args.turnId && m.role === 'user')
    : (() => {
        const last = (record.chat ?? [])[(record.chat ?? []).length - 1]
        return !!last && last.role === 'user' && last.content === args.userText
      })()
  // Dated and attributed like a turn the client would have written (the rescue used to
  // leave both out, so a background-built turn read as undated and anonymous).
  const now = Date.now()
  const author = { id: args.userId }
  if (args.userText && !hasUserTurn) {
    chatDoc({ id: newId(), role: 'user', content: args.userText, at: now, author, ...(args.turnId ? { turnId: args.turnId } : {}) })
  }
  const { content, options } = parseAssistantOptions(args.text)
  chatDoc({
    id: newId(),
    role: 'assistant',
    content: content || args.text,
    at: now,
    author,
    options: options.length ? options : undefined,
    actions: args.actions.length ? args.actions : undefined,
    events: args.events?.length ? args.events : undefined,
    thinking: args.thinking.trim() || undefined,
    usage: args.usage && totalTokens(args.usage) > 0 ? args.usage : undefined,
    durationMs: args.durationMs,
    ...(args.turnId ? { turnId: args.turnId } : {}),
    ...(version
      ? {
          builtVersion: true,
          versionId: version.id,
          ...(version.provenance?.commitId ? { commitId: version.provenance.commitId } : {}),
          builtAt: version.createdAt
        }
      : {})
  })

  // The head carries only the active pointer (+ whatever it already had). Spread the
  // existing head so nothing it holds — meta, provenance — is dropped, and strip the
  // legacy inline arrays now that the content lives in child docs.
  const head: WidgetRecord = { ...record, versions: [], activeVersionId: record.activeVersionId }
  delete (head as { chat?: unknown }).chat
  if (args.apiSpec?.controllers?.length) head.api = args.apiSpec
  writes.push({ collection: 'widget', doc_id: args.widgetId, data: head as unknown as Json })

  // Record the SPEND as a replicated usage event, exactly as the client path does via
  // recordUsage. Detached builds wrote nothing here, so every background/rescued build was
  // missing from Account → Usage and from the per-version token display: the credit ledger
  // knew about the charge but the user's own spend history did not, and the two disagreed
  // for precisely the builds the user never watched happen.
  if (args.usage && totalTokens(args.usage) > 0) {
    const usageId = newId()
    writes.push({
      collection: 'usage',
      doc_id: usageId,
      data: {
        id: usageId,
        time: Date.now(),
        kind: 'widget',
        // A detached run always goes through the platform proxy — a BYOK turn cannot be
        // re-run server-side (the key never leaves the user's browser).
        mode: 'platform',
        model: args.model ?? '',
        label: (args.userText || '(background build)').slice(0, 200),
        widgetId: args.widgetId,
        ...(version ? { versionId: version.id } : {}),
        usage: args.usage
      } as unknown as Json
    })
  }

  const { error } = await db.from('user_docs').upsert(
    writes.map((w) => ({
      user_id: args.userId,
      collection: w.collection,
      doc_id: w.doc_id,
      // jsonb-safe, as the client outbox writes it: one NUL in a tool row must not fail the
      // whole turn's write (and with it the version the build produced).
      data: pgSafe(w.data),
      deleted: false,
      // A non-tab origin: every device's replicator sees a foreign change and pulls.
      origin: 'server:widget-build'
    })),
    { onConflict: 'user_id,collection,doc_id' }
  )
  if (error) throw new Error(`widget doc write failed: ${error.message}`)
  // The widget's FIRST version, on a head nobody has named: the client that would
  // have named it is gone (see widgetAutoTitle.ts), so the caller names it here.
  const needsTitle = !!version && !version.parentId && !headHasTitle(head)
  return {
    versionId: version?.id ?? null,
    needsTitle,
    lineageId: head.lineage?.id ?? null,
    // The widget's live public repo, when it has one: the new commit goes there too.
    repoPush: repoPushFor(head, version, args.userId)
  }
}

/**
 * Finish a generation whose LLM call has already resolved: settle the credit gate,
 * reject a genuinely empty turn (nothing to persist), persist the result, and mark
 * the job done.
 *
 * Extracted from runBuildJob's own success/catch tail so the sweep's detached re-run
 * and the route's bounded "finish it here instead of throwing the work away and
 * waiting for the next sweep tick" path (see generate.post.ts's cancel() handler) share
 * ONE implementation — including the turn-id idempotency guarantee in persistBuildResult.
 * `gate.finish` is idempotent (safe to call more than once; only the first call settles
 * anything), so the caller's own catch calling it again after this rethrows is harmless.
 */
export async function finishGenerationResult(
  db: Db,
  gate: CreditGate,
  job: { id: string; user_id: string; widget_id: string; turn_id?: string | null; payer_id?: string | null },
  args: {
    label: string
    userText: string
    model?: string
    turnId?: string | null
    text: string
    code: string | null
    files?: WidgetFile[] | null
    apiSpec?: WidgetApiSpec | null
    /** The Cloudflare env bag, where the deploy finds its engine. */
    env?: Record<string, unknown> | null
    thinking: string
    actions: WidgetChatAction[]
    events?: WidgetTurnEvent[]
    /** THIS slice's spend — what the gate settles. */
    usage: TokenUsage
    /** The whole turn's spend across slices — what the stored message and the usage event
     *  show. Defaults to `usage` (a turn that ran in one slice). */
    persistUsage?: TokenUsage
    outChars: number
    durationMs: number
  }
): Promise<{ versionId: string | null }> {
  try {
    await gate.finish({ usage: args.usage, outChars: args.outChars, label: args.label })
    const shownUsage = args.persistUsage ?? args.usage

    // NOTHING came back — no prose, no code. Recording that as a finished build writes
    // a blank assistant turn into the durable thread and marks the job done, so every
    // device hydrates an empty bubble that nothing will ever repair: the sweep only
    // rescues jobs that are queued or whose lease expired. Throw instead, so this
    // attempt is retried and, if it keeps coming back empty, ends as a stated failure
    // the user can retry from the chat.
    if (!args.text.trim() && !args.code) {
      throw new Error('the model produced no reply and no widget code')
    }

    const { versionId, needsTitle, lineageId, repoPush } = await persistBuildResult(db, {
      userId: job.user_id,
      widgetId: job.widget_id,
      // Carry the turn's idempotency key so a SECOND rescue of the same turn recognizes it
      // as already recorded and appends nothing (rather than a duplicate version + reply).
      turnId: job.turn_id ?? args.turnId ?? null,
      model: args.model ?? DEFAULT_CODEGEN_MODEL,
      userText: args.userText,
      text: args.text,
      code: args.code ? sanitizeCode(args.code) : null,
      // The tree, not just the entry: a rescued or detached build that dropped it here
      // stored index.js alone, with its imports pointing at files that never landed.
      files: args.files?.length ? sanitizeTree(args.files) : null,
      apiSpec: args.apiSpec,
      thinking: args.thinking,
      actions: args.actions,
      events: args.events,
      usage: totalTokens(shownUsage) > 0 ? shownUsage : null,
      durationMs: args.durationMs
    })
    await markJobDone(db, job.id, versionId)
    // The owner's open-source widget is a live repo: file this commit there (best effort).
    await pushBuiltCommit(db, job.user_id, repoPush ?? null)
    // After the job is done, never before: a name is cosmetic and must not hold the
    // build up. Best effort — nameUnnamedWidget never throws and never overwrites one.
    if (needsTitle) {
      await nameUnnamedWidget(db, {
        userId: job.user_id,
        payerId: job.payer_id,
        widgetId: job.widget_id,
        prompt: args.userText
      })
    }
    // A guest's build on someone else's screen starts nothing on the owner's account.
    if (!job.payer_id || job.payer_id === job.user_id) {
      await finishBuildOnline({
        supabase: db,
        env: args.env,
        userId: job.user_id,
        widgetId: job.widget_id,
        versionId,
        files: args.files,
        lineageId,
        apiSpec: args.apiSpec
      })
    }
    return { versionId }
  } catch (err) {
    await gate.finish({ usage: args.usage, outChars: args.outChars, label: args.label })
    throw err
  }
}

// ── Failed turns: kept, shown, and resumable ────────────────────────────────────────
//
// A build that gives up used to leave NOTHING in the chat: the job row went 'error', the
// thread ended on the user's message, and every device synthesized an empty "interrupted"
// card — the reasoning, the prose, the tool rows, the agents' logs and the files written,
// sometimes an hour and a lot of money of work, were visible nowhere, and Retry started the
// request over from scratch. Now the failed turn is written into the chat from its last
// checkpoint, the row keeps that checkpoint, and Retry continues from it.

/** Provider-side trouble (operator funds, rate limits, an overloaded API): the user did
 *  nothing wrong and the card says "try again shortly" — see aiProviderError. */
const PROVIDER_TROUBLE = /credit balance is too low|insufficient.*quota|exceeded your current quota|overloaded|rate.?limit|\b(429|5\d\d)\b/i

/** An upstream failure that a retry a little later can clear: a 429, a 5xx (529 overloaded
 *  included) the SDK's own retries did not, or a connection that dropped. Our own H3 errors
 *  (statusCode, no `status`) — a 402, a refused request — are not. */
export function isTransientUpstream(err: unknown): boolean {
  const e = (err ?? {}) as { status?: unknown; name?: unknown }
  if (typeof e.status === 'number') return e.status === 429 || e.status >= 500
  return e.name === 'APIConnectionError' || e.name === 'APIConnectionTimeoutError'
}

/** The provider's own sentence out of a raw SDK error (`400 {"type":"error",…}`), capped. */
export function buildFailureDetail(message: string): string {
  const nested = /"message"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(message)
  let text = message
  if (nested) {
    try {
      text = JSON.parse(`"${nested[1]}"`) as string
    } catch {
      text = nested[1]!
    }
  }
  text = text.replace(/\s+/g, ' ').trim()
  return text.length > 300 ? `${text.slice(0, 299)}…` : text
}

/** How a stored failed turn is flagged for its card. */
export function failureFlags(message: string): Pick<WidgetChatMessage, 'aiUnavailable' | 'needCredits' | 'errorDetail'> {
  if (/insufficient_credits/i.test(message)) return { needCredits: true }
  if (PROVIDER_TROUBLE.test(message)) return { aiUnavailable: true }
  const detail = buildFailureDetail(message)
  return detail ? { errorDetail: detail } : {}
}

/**
 * Record a build that gave up as a FAILED TURN in the widget's chat: everything its last
 * checkpoint holds — the timeline (prose, reasoning, every tool row and agent log), the
 * summarized reasoning, the spend, how long it ran — plus the error, flagged retryable and
 * resumable. Never a second answer for the same turn (a settled reply, or the card a watching
 * tab wrote itself, wins). Resolves whether it wrote.
 */
export async function persistBuildFailure(
  db: Db,
  args: {
    userId: string
    widgetId: string
    turnId: string | null
    userText: string
    checkpoint: BuildCheckpoint | null
    message: string
  }
): Promise<boolean> {
  const existing = await readWidgetDoc(db, args.userId, args.widgetId)
  // A deleted widget is not resurrected by its failed build.
  if (existing === null) return false
  const chat = existing?.chat ?? []
  if (args.turnId && chat.some((m) => m.turnId === args.turnId && m.role === 'assistant')) return false

  const cp = args.checkpoint
  // The real reason: a "kept failing" verdict is about attempts; the checkpoint says what failed.
  const reason = cp?.failure?.message && /kept failing/i.test(args.message) ? cp.failure.message : args.message
  const events: WidgetTurnEvent[] = [...(cp?.events ?? [])]
  if (!events.some((e) => e.type === 'error')) events.push({ id: newId(), type: 'error', message: reason.slice(0, 500) })

  const writes: { collection: string, doc_id: string, data: Json }[] = []
  let seq = chat.length
  const chatDoc = (message: WidgetChatMessage) => {
    writes.push({
      collection: 'widget-chat',
      doc_id: `${args.widgetId}${WIDGET_CHILD_SEP}${message.id}`,
      data: { widgetId: args.widgetId, seq: seq++, message } as unknown as Json
    })
  }
  const now = Date.now()
  const author = { id: args.userId }
  const hasUserTurn = args.turnId
    ? chat.some((m) => m.turnId === args.turnId && m.role === 'user')
    : chat.at(-1)?.role === 'user' && chat.at(-1)?.content === args.userText
  if (args.userText && !hasUserTurn) {
    chatDoc({ id: newId(), role: 'user', content: args.userText, at: cp?.startedAt ?? now, author, ...(args.turnId ? { turnId: args.turnId } : {}) })
  }
  const usage = cp?.usage && totalTokens(cp.usage) > 0 ? cp.usage : undefined
  chatDoc({
    id: newId(),
    role: 'assistant',
    content: '',
    at: now,
    author,
    error: true,
    retryable: true,
    resumable: true,
    ...failureFlags(reason),
    events: capTurnEvents(events),
    ...(cp?.thinking?.trim() ? { thinking: cp.thinking } : {}),
    ...(usage ? { usage } : {}),
    ...(cp ? { durationMs: Math.max(0, now - cp.startedAt) } : {}),
    ...(args.turnId ? { turnId: args.turnId } : {})
  })
  // What it spent is real spend, failed or not: Account → Usage shows it like any build.
  if (usage) {
    const usageId = newId()
    writes.push({
      collection: 'usage',
      doc_id: usageId,
      data: {
        id: usageId,
        time: now,
        kind: 'widget',
        mode: 'platform',
        model: '',
        label: (args.userText || '(failed build)').slice(0, 200),
        widgetId: args.widgetId,
        usage
      } as unknown as Json
    })
  }

  const { error } = await db.from('user_docs').upsert(
    writes.map((w) => ({
      user_id: args.userId,
      collection: w.collection,
      doc_id: w.doc_id,
      data: pgSafe(w.data),
      deleted: false,
      origin: 'server:widget-build'
    })),
    { onConflict: 'user_id,collection,doc_id' }
  )
  if (error) throw new Error(`failed-turn write failed: ${error.message}`)
  return true
}

/**
 * A durable build gave up for good: mark the row failed and record the failed turn in the
 * chat from the checkpoint the row keeps (see persistBuildFailure). The row is RETAINED with
 * that checkpoint (see the sweep's retention) so Retry can continue it. Never throws.
 */
export async function failBuildJob(
  db: Db,
  job: { id: string; user_id: string; widget_id: string; turn_id?: string | null; payload?: unknown },
  message: string
): Promise<void> {
  await markJobError(db, job.id, message)
  try {
    // The row as it stands now: the failing slice saved its checkpoint after this caller
    // read the row.
    const { data } = await db.from('widget_build_jobs').select('payload, turn_id').eq('id', job.id).maybeSingle()
    const payload = ((data as { payload?: unknown } | null)?.payload ?? job.payload ?? {}) as WidgetBuildPayload
    await persistBuildFailure(db, {
      userId: job.user_id,
      widgetId: job.widget_id,
      turnId: (data as { turn_id?: string | null } | null)?.turn_id ?? job.turn_id ?? payload.turnId ?? null,
      userText: (payload.userText ?? '').trim(),
      checkpoint: isBuildCheckpoint(payload.resume) ? payload.resume : null,
      message
    })
  } catch (err) {
    console.error('[widget-build] the failed turn could not be recorded in the chat', job.id, err)
  }
}

export type ResumeBuildOutcome =
  /** Parked for a retry from its checkpoint: claim it (/jobs/:id/continue) or let the sweep. */
  | { status: 'resumed'; jobId: string; events: WidgetTurnEvent[]; createdAt: number }
  /** Still queued or running somewhere: follow it. */
  | { status: 'active'; jobId: string; events: WidgetTurnEvent[]; createdAt: number }
  /** Nothing to continue: no such turn (or its row is gone), a BYOK turn, or a finished one. */
  | { status: 'missing' | 'byok' | 'done' }

/**
 * Retry a FAILED or STOPPED turn by CONTINUING it: the job row is parked for a retry with its
 * checkpoint — the conversation so far, every file written, the timeline — and a note telling
 * the model to carry on rather than start over. The failed turn's card leaves the chat (its
 * rows, error included, live on in the resumed turn's timeline, which continues from them).
 */
export async function resumeBuildJob(db: Db, userId: string, turnId: string): Promise<ResumeBuildOutcome> {
  const { data: row, error } = await db
    .from('widget_build_jobs')
    .select('*')
    .eq('user_id', userId)
    .eq('turn_id', turnId)
    .maybeSingle()
  if (error) throw new Error(`build read failed: ${error.message}`)
  if (!row) return { status: 'missing' }
  if (row.byok) return { status: 'byok' }
  if (row.status === 'done') return { status: 'done' }
  const payload = (row.payload ?? {}) as unknown as WidgetBuildPayload
  if (!Array.isArray(payload.messages) || !payload.messages.length) return { status: 'missing' }
  const cp = isBuildCheckpoint(payload.resume) ? payload.resume : null
  const createdAt = Date.parse(row.created_at) || Date.now()
  const events = cp?.events ?? []
  if (row.status === 'queued' || row.status === 'running') return { status: 'active', jobId: row.id, events, createdAt }

  // error / cancelled → a retry that continues. The note rides on the checkpoint's loop (a turn
  // with no completed round gets a fresh one, so the model still hears about its files).
  const why = row.status === 'cancelled' ? 'it was stopped' : buildFailureDetail(row.error ?? cp?.failure?.message ?? '')
  const note = resumeNoteFor('retry', cp?.files ?? null, 0, why)
  const resume: BuildCheckpoint | undefined = cp
    ? {
        ...cp,
        loop: cp.loop ? { ...cp.loop, note } : freshLoopCheckpoint(CHAT_MAX_ROUNDS, cp.probedUrls ?? [], note, parseTeamMode(payload.team)),
        // A fresh start on escalation, and the retry marker for the timeline.
        idle: 0,
        cuts: 0,
        failure: { message: (row.error ?? cp.failure?.message ?? 'stopped').slice(0, 500), at: Date.now() }
      }
    : undefined
  const { data: parked, error: parkError } = await db
    .from('widget_build_jobs')
    .update({
      status: 'running',
      phase: 'retrying',
      attempts: 0,
      error: null,
      cancelled_at: null,
      lease_until: new Date(Date.now() + PARKED_LEASE_MS).toISOString(),
      payload: pgSafe(resume ? { ...payload, resume } : payload) as unknown as Json
    })
    .eq('id', row.id)
    .in('status', ['error', 'cancelled'])
    .select('id')
  if (parkError) throw new Error(`build resume failed: ${parkError.message}`)
  // Someone else moved it meanwhile (another device's Retry): follow whatever it is now.
  if (!parked?.length) return { status: 'active', jobId: row.id, events, createdAt }

  await dropFailedTurnCards(db, userId, row.widget_id, turnId)
  return { status: 'resumed', jobId: row.id, events, createdAt }
}

/** Tombstone the failed / stopped assistant cards of `turnId` — the resumed turn replaces
 *  them, and its timeline carries their rows. A settled reply is never touched. Best effort. */
async function dropFailedTurnCards(db: Db, userId: string, widgetId: string, turnId: string): Promise<void> {
  try {
    const rec = await readWidgetDoc(db, userId, widgetId)
    const stale = (rec?.chat ?? []).filter((m) => m.role === 'assistant' && m.turnId === turnId && (m.retryable || m.error || m.stopped))
    if (!stale.length) return
    const { error } = await db.from('user_docs').upsert(
      stale.map((m) => ({
        user_id: userId,
        collection: 'widget-chat',
        doc_id: `${widgetId}${WIDGET_CHILD_SEP}${m.id}`,
        data: null,
        deleted: true,
        origin: 'server:widget-build'
      })),
      { onConflict: 'user_id,collection,doc_id' }
    )
    if (error) console.warn('[widget-build] could not drop the failed turn card', widgetId, error.message)
  } catch (err) {
    console.warn('[widget-build] could not drop the failed turn card', widgetId, err)
  }
}

/** How one slice of a durable build ended. Failures still THROW (the caller meters them
 *  against MAX_ATTEMPTS); these are the outcomes that are not failures. */
export type BuildRunOutcome =
  | { status: 'done'; versionId: string | null }
  /** The slice handed over: the turn continues from its checkpoint (`slice` runs next). */
  | { status: 'continued'; slice: number }
  /** Terminal, already recorded on the row (deleted widget, a step that never fits). */
  | { status: 'stopped'; reason: string }

/**
 * Where a slice run by executeBuildJob streams its activity, when someone is watching it
 * live (the /jobs/:id/continue route): the same activity records the generate route
 * emits, the builder's prose, and its round boundaries.
 */
export interface BuildSink {
  event: (ev: ActivityEvent) => void
  text: (delta: string) => void
  boundary: () => void
}

export interface ExecuteBuildOptions {
  /** Stream the slice live (see BuildSink). */
  sink?: BuildSink
  /** This slice's hard wall clock. The sweep's default (WIDGET_BUILD_TIMEOUT_MS) fits a
   *  cron invocation; an attached slice passes WIDGET_BUILD_ATTACHED_MAX_MS and relies on the
   *  stall watchdog instead (see WIDGET_BUILD_STALL_MS). */
  hardCapMs?: number
  /** Aborted by the caller (the watching client went away): the slice hands over from its
   *  last checkpoint instead of failing. */
  signal?: AbortSignal
}

/**
 * Run one SLICE of a durable job: credit gate → the same chat tool loop the route runs,
 * resumed from the job's checkpoint when it has one → either the finished turn persisted
 * into user_docs (job 'done'), or a hand-over to the next slice. Throws on failure; the
 * sweep decides between requeue and terminal error by attempt count.
 */
export async function executeBuildJob(db: Db, job: JobRow, opts: ExecuteBuildOptions = {}): Promise<BuildRunOutcome> {
  const payload = (job.payload ?? {}) as unknown as WidgetBuildPayload
  const messages = Array.isArray(payload.messages) ? payload.messages : []
  if (!messages.length) throw new Error('job payload has no messages')

  // LEASE HEARTBEAT. The claim takes a short lease; renewing it while we are demonstrably
  // alive is what stops a second worker claiming (and charging for) a run that is fine.
  const stopHeartbeat = startLeaseHeartbeat(db, job.id)
  try {
    return await runBuildJob(db, job, payload, messages, opts)
  } finally {
    stopHeartbeat()
  }
}

/**
 * The version a rescued turn is editing.
 *
 * Read from the stored record rather than reconstructed from the payload: the file tools
 * operate on a real tree, and seeding from an empty one would make the model believe the
 * widget has no files and rebuild it from scratch. Absent/unreadable degrades to an empty
 * tree, which is what a first build legitimately starts from.
 */
async function activeVersionForJob(db: Db, job: JobRow): Promise<WidgetVersion | null> {
  try {
    const rec = await readWidgetDoc(db, job.user_id, job.widget_id)
    if (!rec) return null
    return rec.versions.find((v) => v.id === rec.activeVersionId) ?? rec.versions.at(-1) ?? null
  } catch {
    return null
  }
}

/** The body of a slice. Split out so executeBuildJob can own the lease heartbeat. */
async function runBuildJob(
  db: Db,
  job: JobRow,
  payload: WidgetBuildPayload,
  messages: ChatTurn[],
  opts: ExecuteBuildOptions
): Promise<BuildRunOutcome> {

  // A deleted widget must not be resurrected by a straggler build.
  const doc = await readWidgetDoc(db, job.user_id, job.widget_id)
  if (doc === null) {
    await markJobError(db, job.id, 'widget deleted')
    return { status: 'stopped', reason: 'widget deleted' }
  }

  const resume = isBuildCheckpoint(payload.resume) ? payload.resume : null

  const config = useRuntimeConfig() as { anthropicApiKey?: string }
  const apiKey = config.anthropicApiKey || process.env.NUXT_ANTHROPIC_API_KEY || process.env.ANTHROPIC_API_KEY
  if (!apiKey) throw new Error('Anthropic API key not configured')

  const { model, billingModel, speed } = turnModel(
    buildModelOverride() ?? (payload.model && isCodegenModel(payload.model) ? payload.model : DEFAULT_CODEGEN_MODEL),
    payload.speed
  )
  const inputChars = chatInputChars(messages)
  const label = (payload.label ?? '').trim().slice(0, 200) || 'widget chat'
  const maxRounds = CHAT_MAX_ROUNDS // chat mode (mirror of the route)

  // A step cut off again and again runs with reasoning off (see ESCALATE_AFTER_IDLE_SLICES):
  // the same output budget then goes to the files, and the step is shorter.
  const escalated = Math.max(resume?.idle ?? 0, resume?.cuts ?? 0) >= ESCALATE_AFTER_IDLE_SLICES
  const { thinking: thinkingOn, effort: turnEffort } = buildJobReasoning(escalated ? { ...payload, lite: true } : payload, model)
  // An escalated step stays light whatever the knob says: it is being rescued.
  const effort = escalated ? turnEffort : buildEffortOverride(turnEffort)

  // Bill whoever paid for the live turn, not whoever owns the job row — see
  // createBuildJob's `payerId`. Each slice holds and settles its OWN spend.
  // Seeded from the checkpoint's tree when the turn already changed files, else from the
  // widget's CURRENT stored tree, so a rescued turn edits the same repo the client was
  // editing rather than starting from an empty one.
  const seedFiles = resume?.files ?? versionFiles(await activeVersionForJob(db, job))
  const greenfield = !resume && isGreenfieldTree(seedFiles)
  const plannerOn = !resume && !payload.plan && !payload.solo && buildPlannerEnabled()
  const team = parseTeamMode(payload.team)
  const teamReserve = teamReserveOutputTokens(team, plannerOn && greenfield)
  const gate = await openCreditGateForUser(job.payer_id ?? job.user_id, {
    ...(teamReserve > 0 ? { extraOutputTokens: teamReserve } : {}),
    model: billingModel,
    maxTokens: CODEGEN_MAX_TOKENS,
    inputCap: estimateTokens(inputChars + WIDGET_CHAT_SYSTEM.length),
    // A slice's rounds: the builder's share + the verifier's repair + the subagent budget
    // (mirror of the generate route — the hold must not depend on who runs the turn).
    rounds: CHAT_SLICE_ROUNDS + 1 + SUBAGENT_ROUND_BUDGET,
    kind: 'widget',
    route: 'task:widgets:build',
    // The same output floor the route enforces. Omitting it here was not a harmless
    // difference — see codegenMinOutputTokens for what a rescued build did without it.
    minOutputTokens: codegenMinOutputTokens(model, thinkingOn),
    // The hold outlives the slice it pays for (see buildHoldTtlSeconds).
    ttlSeconds: buildHoldTtlSeconds(opts.hardCapMs ?? WIDGET_BUILD_TIMEOUT_MS)
  })

  const allowed = new Set((payload.docIndex ?? []).flatMap((d) => d.paths ?? []))
  const timer = createTurnTimer()
  const jobEnv = (globalThis as { __env__?: Record<string, unknown> }).__env__ ?? null
  let capturedFiles: WidgetFile[] | null = resume?.files ?? null
  let capturedCode: string | null = capturedFiles ? entryCode({ files: capturedFiles }) : null
  const draft = createRepoDraft(seedFiles)
  // The turn's timeline — the same recorder the browser and the route feed, so a
  // rescued turn carries the transcript a connected tab would have recorded — and the
  // live checkpoint of it, so a device looking at this widget sees the rows arrive. A
  // resumed slice continues the earlier slices' timeline, marked where it picked up.
  const recorder = createTurnRecorder(resume ? { seed: resume.events } : {})
  const sliceNo = (resume?.slices ?? 0) + 1
  if (resume) recorder.slice(sliceNo, resume.failure ? 'retry' : resume.idle > 0 ? 'resume' : 'time')
  const pump = createProgressPump({ events: () => recorder.events(), push: (p) => pushProgress(db, job.id, p), timings: () => timer.snapshot() })
  const checkpoints = createCheckpointWriter(db, job.id, payload)
  const sink = opts.sink

  // Mirrors the generate route: probe bookkeeping so write_widget flags any
  // ctx.data.http() endpoint the code ships unverified (once per turn).
  const probedUrls: string[] = resume ? [...resume.probedUrls] : []
  let probeWarned = resume?.probeWarned ?? false
  const executeTool = async (name: string, input: Record<string, unknown>, ctx?: ToolCallContext): Promise<string | ToolExecution> => {
    if (isRepoTool(name)) {
      const before = draft.revision
      const result = draft.apply(name, input, ctx?.agent)
      const execution = (content: string): ToolExecution => ({
        content,
        ok: draft.lastOk,
        ...(draft.lastChange ? { meta: changeMeta(draft.lastChange) } : {})
      })
      if (draft.revision !== before) {
        capturedFiles = draft.snapshot()
        capturedCode = entryCode({ files: capturedFiles })
        emitTree()
      }
      // Only a WRITE earns the nudge (see the generate route's executor).
      if (draft.revision === before) return execution(result)
      const unprobedTree = unprobedHttpUrls(scannableCode({ files: draft.snapshot() }), probedUrls)
      const warn = unprobedTreeWarning(unprobedTree, probeWarned)
      if (!warn) return execution(result)
      probeWarned = true
      return execution(`${result}\n\n${warn}`)
    }
    if (name === 'write_widget') {
      const code = String((input as { code?: unknown })?.code ?? '')
      if (code.trim()) {
        // Deprecated alias — and the reason it must keep working: this sweep replays
        // payloads recorded before the file tools existed.
        const before = draft.revision
        const refusal = draft.apply('write_file', { path: ENTRY_PATH, content: code })
        // A refused write (size caps) changes nothing; see the generate route.
        if (draft.revision === before) return refusal
        capturedFiles = draft.snapshot()
        capturedCode = entryCode({ files: capturedFiles })
        emitTree()
      }
      const unprobed = unprobedHttpUrls(code, probedUrls)
      const result = writeWidgetToolResult(unprobed, probeWarned)
      if (unprobed.length) probeWarned = true
      return result
    }
    if (name === 'probe_url') {
      // Same fetch path (and SSRF rules) as the runtime ctx.data.http() proxy — see
      // the generate route's executor, which this mirrors for detached re-runs.
      const req = probeRequestFrom(input as Record<string, unknown>)
      probedUrls.push(req.url)
      try {
        const res = await openHttpFetch(req)
        return formatProbeResult(res)
      } catch (err) {
        return formatProbeFailure(err)
      }
    }
    if (name === 'search_public_apis') {
      const query = String((input as { query?: unknown })?.query ?? '')
      const { apis } = await loadServerPublicApiDirectory()
      return formatApiSearchResults(query, searchPublicApis(apis, query))
    }
    // A background run has no tab, hence no console: say so instead of waiting.
    if (name === 'run_js') return BROWSER_TOOL_TIMEOUT_RESULT
    if (name !== 'get_venue_doc') return `Unknown tool: ${name}`
    const path = String(input?.path ?? '')
    if (!allowed.has(path)) return `Document '${path}' is not available.`
    const text = await loadServerDoc(path)
    if (text == null) return `Document '${path}' not found.`
    return text.length > MAX_DOC_CHARS ? `${text.slice(0, MAX_DOC_CHARS)}\n…(truncated)` : text
  }
  /** A watching client gets the tree as it changes (the same `widget` record the route sends). */
  function emitTree(): void {
    if (!sink || capturedCode == null) return
    sink.event(capturedFiles && capturedFiles.length > 1
      ? { t: 'widget', code: capturedCode, files: capturedFiles }
      : { t: 'widget', code: capturedCode })
  }

  // Our own clocks: the slice's hard cap, and the stall watchdog (a stuck round, not a long
  // one). The caller's signal (a watching client that left) aborts too, told apart below.
  const ac = new AbortController()
  let timedOut = false
  const hardCapMs = opts.hardCapMs ?? WIDGET_BUILD_TIMEOUT_MS
  const timeout = setTimeout(() => { timedOut = true; ac.abort() }, hardCapMs)
  const stall = createStallWatch(widgetBuildStallMs(), () => { timedOut = true; ac.abort() })
  const alive = () => stall.touch()
  const onCallerAbort = () => ac.abort()
  opts.signal?.addEventListener('abort', onCallerAbort)
  let usage = zeroUsage()
  let capturedApiSpec: WidgetApiSpec | null = resume?.apiSpec ?? null
  const priorUsage = resume?.usage ?? zeroUsage()
  let thinking = resume?.thinking ?? ''
  let outChars = resume?.outChars ?? 0
  const sliceStartedAt = Date.now()
  const startedAt = resume?.startedAt ?? sliceStartedAt
  const budget = createSliceBudget({ startedAt: sliceStartedAt, granted: gate.granted, model: billingModel })
  // Whether this slice completed a round (and so moved the turn forward).
  let progressed = false
  // The user pressed Stop while this slice ran (on any device). Read at every round
  // boundary: a long build must stop within a round, not run to the end of its slice and
  // then persist a turn the user retracted.
  let cancelledByUser = false
  const pollCancelled = () => {
    void jobWasCancelled(db, job.id).then((c) => {
      if (c && !cancelledByUser) {
        cancelledByUser = true
        ac.abort()
      }
    })
  }

  const checkpointWith = (loop: LoopCheckpoint | null, extra: Partial<BuildCheckpoint> = {}): BuildCheckpoint =>
    makeBuildCheckpoint({
      loop,
      files: capturedFiles,
      events: recorder.events(),
      usage: addUsage(priorUsage, usage),
      thinking,
      outChars,
      startedAt,
      slices: resume?.slices ?? 0,
      idle: 0,
      probedUrls,
      probeWarned,
      ...(capturedApiSpec ? { apiSpec: capturedApiSpec } : {}),
      ...extra
    })

  if (sink) sink.event({ t: 'snapshot', events: capTurnEvents(recorder.events()) })

  /** Hand the turn to the next slice from `cp`. Resolves false when the row was no longer
   *  ours to hand over (cancelled / settled meanwhile). */
  const handOver = async (cp: BuildCheckpoint): Promise<boolean> => {
    checkpoints.save(cp)
    const saved = await checkpoints.flush()
    await pump.flush()
    pump.stop()
    // Never hand over on a checkpoint that did not land: the next slice would start from an
    // older one and redo everything since. A failure instead — retried, and bounded.
    if (!saved) throw new CheckpointWriteError(job.id)
    return requeueContinuation(db, job.id, { progressed })
  }

  /**
   * A REAL failure of this slice (an upstream error, a write that would not land): save
   * everything it had before the caller decides between a retry and giving up. The loop as
   * of its last completed round, the files AS THEY ARE NOW (a step that failed half-way
   * still wrote what it wrote), the whole timeline with the error on it, the spend so far.
   * Both a retry and the user's Retry continue from here — the work is never thrown away.
   */
  const saveFailure = async (err: unknown): Promise<void> => {
    try {
      const message = (err instanceof Error ? err.message : String(err)) || 'the build failed'
      const last = checkpoints.latest()
      const loop = last?.loop ?? resume?.loop ?? null
      const note = resumeNoteFor('failed', capturedFiles, 0, message)
      recorder.error(undefined, message)
      const cp = checkpointWith(loop ? { ...loop, note } : freshLoopCheckpoint(maxRounds, probedUrls, note, team), {
        slices: sliceNo,
        idle: resume?.idle ?? 0,
        cuts: resume?.cuts ?? 0,
        events: recorder.settle(),
        failure: { message: message.slice(0, 500), at: Date.now() }
      })
      checkpoints.save(cp)
      await checkpoints.flush()
      // Every device watching the build sees the failure as a row of its timeline now, not
      // only once a retry starts (the pump stopped with the slice).
      await pushProgress(db, job.id, { events: cp.events, at: Date.now(), timings: timer.snapshot() })
    } catch (saveErr) {
      console.error('[widget-build] could not save the failed slice', job.id, saveErr)
    }
  }

  // The owner's per-agent Stop, from any device (crew_lane_stops, see migration 0190).
  const laneStops = createLaneStops()
  const stopPolling = pollLaneStops(db, { runKind: 'build', runId: job.id }, (laneId) => laneStops.stop(laneId))
  try {
    const text = await runWidgetToolLoop({
      client: new Anthropic({ apiKey }) as never,
      model,
      speed,
      team,
      maxTokens: gate.cappedMaxTokens,
      thinking: thinkingOn,
      effort,
      timer,
      planner: plannerOn
        ? { userText: (payload.userText ?? '').trim(), files: seedFiles, greenfield, billingModel }
        : undefined,
      onAck: (delta) => { alive(); recorder.ack(delta); pump.note(false); sink?.event({ t: 'ack', d: delta }) },
      onPlan: (plan) => { alive(); recorder.plan(plan); pump.note(true); sink?.event({ t: 'plan', plan }) },
      onApiSpec: (spec) => { capturedApiSpec = spec; sink?.event({ t: 'api-spec', spec }) },
      serverTools: payload.webSearch ? [WEB_SEARCH_TOOL] : undefined,
      system: WIDGET_CHAT_SYSTEM,
      userContent: '',
      history: chooseEngine(jobEnv) === 'off' ? withBackendsOffNote(messages) : messages,
      tools: WIDGET_CHAT_TOOLS,
      maxRounds,
      executeTool,
      // The verifier runs on rescued builds too — a detached turn's code deserves
      // the same lint + endpoint probes + one repair round the live route gets.
      // Headless: no stream to carry events — the recorder keeps the timeline for the
      // persisted turn. Plan mode is honoured; delegation is armed (build agents
      // included) with this slice's backstop as the deadline.
      plan: payload.plan === true,
      agents: { deadlineAt: sliceStartedAt + hardCapMs, outputLeft: () => budget.outputLeft(), stopSignal: (laneId) => laneStops.signalFor(laneId) },
      slice: {
        resume: resume?.loop ?? undefined,
        onCheckpoint: (loop) => {
          progressed = true
          checkpoints.save(checkpointWith(loop))
          pollCancelled()
        },
        shouldYield: () => budget.shouldYield()
      },
      verify: {
        lint: buildVerifierLint(),
        snapshot: () => (capturedFiles ? { code: capturedCode ?? '', files: capturedFiles } : null),
        maxRepairRounds: BUILD_MAX_REPAIR_ROUNDS,
        preflight: (files) => preflightBackend({ files, env: jobEnv, runId: job.id })
      },
      signal: ac.signal,
      onActivity: alive,
      onDelta: (delta) => { alive(); outChars += delta.length; recorder.text(delta); pump.note(false); sink?.text(delta) },
      onTurnBoundary: () => { alive(); recorder.textBoundary(); pump.note(false); sink?.boundary() },
      onThinking: (delta) => { alive(); thinking += delta; recorder.thinking(delta); pump.note(false); sink?.event({ t: 'thinking', d: delta }) },
      onPhase: (p) => { alive(); pushPhase(db, job.id, p); sink?.event({ t: 'phase', phase: p }) },
      onAgent: (ev) => { alive(); recorder.agent(ev); pump.note(true); sink?.event({ t: 'agent', ...ev }) },
      onAgentLog: (ev) => {
        alive()
        recorder.agentLog(ev)
        pump.note(ev.kind === 'write' || ev.kind === 'boundary')
        sink?.event({ t: 'agent-log', ...ev })
      },
      onTodo: (items) => { alive(); recorder.todo(items); pump.note(true); sink?.event({ t: 'todo', items }) },
      onPlot: (spec) => { alive(); recorder.plot(spec); pump.note(true); sink?.event({ t: 'plot', spec }) },
      onToolStart: (e) => {
        alive()
        recorder.toolStart(e)
        pump.note(true)
        sink?.event({ t: 'tool', name: e.name, input: toolInputLabel(e.input), ...(e.id ? { id: e.id } : {}), args: boundToolInput(e.name, e.input), ...(e.agent ? { agent: e.agent } : {}) })
      },
      onToolEnd: (e) => {
        alive()
        recorder.toolEnd(e)
        pump.note(true)
        sink?.event({
          t: 'tool',
          name: e.name,
          input: toolInputLabel(e.input),
          done: true,
          ...(e.id ? { id: e.id } : {}),
          args: boundToolInput(e.name, e.input),
          ok: e.ok,
          ms: e.ms,
          result: e.result.length > TOOL_RESULT_WIRE_CHARS ? `${e.result.slice(0, TOOL_RESULT_WIRE_CHARS)}…` : e.result,
          ...(e.meta ? { meta: e.meta } : {}),
          ...(e.agent ? { agent: e.agent } : {})
        })
      },
      onSearchStart: ({ toolUseId, query, agent }) => {
        alive()
        recorder.searchStart({ id: toolUseId, query, agent })
        pump.note(true)
        sink?.event({ t: 'search', id: toolUseId, query, ...(agent ? { agent } : {}) })
      },
      onSearchResult: ({ toolUseId, results, error, agent }) => {
        alive()
        recorder.searchEnd({ id: toolUseId, results, error, agent })
        pump.note(true)
        sink?.event({ t: 'search', id: toolUseId, done: true, results, error, ...(agent ? { agent } : {}) })
      },
      onWidgetCodeDelta: (patch) => {
        alive()
        if (!sink) return
        sink.event('replace' in patch
          ? { t: 'widget-delta', code: patch.replace, ...(patch.path ? { path: patch.path } : {}) }
          : { t: 'widget-append', d: patch.append })
      },
      onUsage: (u, info) => {
        alive()
        usage = addUsage(usage, u)
        budget.note(u)
        recorder.usage(u, info)
        pump.note(true)
        sink?.event({
          t: 'usage', round: info.round, ...(info.agent ? { agent: info.agent } : {}),
          input: u.inputTokens, output: u.outputTokens, cacheRead: u.cacheReadTokens, cacheWrite: u.cacheWriteTokens
        })
      }
    })
    // The last checkpoint — of the settled timeline — before the stored turn replaces
    // it, then no more writes: a late write landing after markJobDone would resurrect
    // a spinner nobody can clear.
    const events = recorder.settle()
    await pump.flush()
    pump.stop()
    // Stopped on purpose meanwhile: settle the spend, persist nothing.
    if (cancelledByUser || (await jobWasCancelled(db, job.id))) {
      await gate.finish({ usage, outChars, label })
      return { status: 'stopped', reason: 'cancelled' }
    }
    reportTurnTimings(job.id, timer.snapshot())
    sink?.event({ t: 'timing', timings: timer.snapshot() })
    const { versionId } = await finishGenerationResult(db, gate, job, {
      label,
      userText: (payload.userText ?? '').trim(),
      model: billingModel,
      turnId: payload.turnId,
      text,
      code: capturedCode,
      files: capturedFiles,
      apiSpec: capturedApiSpec,
      env: jobEnv,
      thinking,
      actions: recorder.actions(),
      events,
      usage,
      persistUsage: addUsage(priorUsage, usage),
      outChars,
      durationMs: Date.now() - startedAt
    })
    return { status: 'done', versionId }
  } catch (err) {
    await gate.finish({ usage, outChars, label })
    // A CLEAN HAND-OVER: the slice did its share (clock or credit hold). The checkpoint
    // carries the turn into the next slice.
    if (err instanceof LoopYield) {
      const handed = await handOver(checkpointWith(err.checkpoint, { slices: sliceNo, cuts: 0 }))
      return handed ? { status: 'continued', slice: sliceNo + 1 } : { status: 'stopped', reason: 'cancelled' }
    }
    pump.stop()
    if (cancelledByUser) return { status: 'stopped', reason: 'cancelled' }
    // Cut off mid-round — our own backstop, the watching client leaving, or a module too
    // long for one write. None of these fails the turn, ever: it resumes from the last
    // completed round, told what happened — and a step cut off repeatedly escalates
    // (reasoning off, firmer instructions to write smaller and delegate) rather than stop.
    const truncated = err instanceof CodegenOutputTruncatedError
    if (ac.signal.aborted || truncated) {
      const last = checkpoints.latest()
      // A watching client leaving is not the step's fault; only our backstop and an
      // output-capped write count toward escalation.
      const callerLeft = !timedOut && !truncated && !!opts.signal?.aborted
      const idle = progressed || callerLeft ? 0 : (resume?.idle ?? 0) + 1
      const cuts = callerLeft ? (resume?.cuts ?? 0) : (resume?.cuts ?? 0) + 1
      const loop = last?.loop ?? resume?.loop ?? null
      const note = resumeNoteFor(truncated ? 'truncated' : 'cut', capturedFiles, Math.max(idle, cuts))
      const cp = checkpointWith(loop ? { ...loop, note } : null, {
        slices: sliceNo,
        idle,
        cuts,
        // The timeline as of the last completed round: the cut-off round's rows belong
        // to a step that is about to be re-run.
        events: last?.events ?? resume?.events ?? recorder.events()
      })
      // A turn with no completed round yet resumes from the start of its history — the
      // note still rides along so the model knows the files it may already have.
      if (!loop) cp.loop = freshLoopCheckpoint(maxRounds, probedUrls, note, team)
      const handed = await handOver(cp)
      if (!handed) return { status: 'stopped', reason: 'cancelled' }
      if (timedOut) console.warn('[widget-build] slice backstop hit mid-round — resuming from the last round', job.id, sliceNo)
      return { status: 'continued', slice: sliceNo + 1 }
    }
    // A real failure. Everything this slice had goes onto the row first; the caller then
    // retries it (from here) or gives up and records the failed turn in the chat.
    await saveFailure(err)
    throw err
  } finally {
    stopPolling()
    clearTimeout(timeout)
    stall.stop()
    opts.signal?.removeEventListener('abort', onCallerAbort)
  }
}
