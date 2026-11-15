// The shapes a durable widget build is made of: the job row, the payload stored on it, the
// checkpoint a slice resumes from, and how a slice reports back. See server/utils/widgetBuildJobs.ts.

import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'
import type { ChatTurn, LoopCheckpoint } from '../../app/codegen/widgetToolLoop'
import type { WidgetTurnEvent } from '../../app/codegen/turnEvents'
import type { ActivityEvent } from '../../app/codegen/activity'
import type { WidgetFile } from '../../app/widgets/files'
import type { TokenUsage } from '../../app/codegen/usage'
import type { TeamMode } from '../../app/codegen/teamMode'
import type { WidgetApiSpec } from '~/widgets/apiSpec'

export type Db = SupabaseClient<Database>
export type JobRow = Database['public']['Tables']['widget_build_jobs']['Row']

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
  /** A deliberate Stop of this durable parent also cancels this build. */
  copilotRunId?: string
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
