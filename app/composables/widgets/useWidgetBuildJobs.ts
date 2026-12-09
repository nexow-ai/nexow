// Cross-device awareness of durable background widget builds (widget_build_jobs).
//
// A platform-mode chat build whose browser disconnected keeps running server-side
// (see server/utils/widgetBuildJobs.ts). This composable is how ANY signed-in device
// knows that: it mirrors the user's ACTIVE (queued/running) jobs into shared state,
// keyed by widget id, over one realtime channel per tab (the useAppSignals pattern,
// started/stopped from plugins/widget-build-jobs.client.ts).
//
// Events are treated as ADVISORY, notify-then-fetch style (the user_docs precedent):
// a job row carries the full request payload, which can exceed the realtime record
// cap, so on any event we refetch the slim active set instead of trusting the event
// payload. A widget leaving the active set means its job settled — 'done' arrives
// through user_docs replication (the built record), 'error' surfaces as the chat's
// retryable interrupted card.

import { stopLocalLaneIn, widgetLaneScope } from '~/crew/crewStops'
import type { RealtimeChannel } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'
import { createTurnRecorder, settledSeed, type TurnRecorder, type WidgetTurnEvent } from '~/codegen/turnEvents'
import { onWake } from '~/sync/wake'
import { isPendingBrowserTool, type PendingBrowserTool } from '~/codegen/replTool'
import { createActivityReplayer } from '~/codegen/activityReplay'
import { AI_STREAM_BUILD_STALL_MS, AI_STREAM_OPEN_MS, deadlineSignal, stallGuarded } from '~/codegen/streamWatchdog'
import { operatorFundsFailure } from '~/codegen/credits'

export interface ActiveWidgetBuild {
  jobId: string
  status: 'queued' | 'running'
  /** Coarse live phase (thinking / reading-docs / writing) pushed by the runner. */
  phase: string | null
  updatedAt: number
  /** When the job was created — the elapsed clock of a build this tab did not start. */
  createdAt?: number
  /** The run's checkpointed timeline (see server/utils/widgetBuildJobs progress), so a
   *  build running elsewhere paints its rows here in near-realtime. */
  events?: WidgetTurnEvent[]
  /** When that progress was written. */
  progressAt?: number
  /** A run_js call the server-side loop is waiting on THIS account's tab to run. */
  pendingTool?: PendingBrowserTool
}

/** The row's `progress` column as the runner writes it; anything else is ignored. */
function parseProgress(raw: unknown): { events: WidgetTurnEvent[]; at: number } | null {
  if (!raw || typeof raw !== 'object') return null
  const p = raw as { events?: unknown; at?: unknown }
  if (!Array.isArray(p.events)) return null
  const events = p.events.filter((e): e is WidgetTurnEvent => !!e && typeof e === 'object' && typeof (e as { id?: unknown }).id === 'string' && typeof (e as { type?: unknown }).type === 'string')
  return { events, at: typeof p.at === 'number' ? p.at : 0 }
}

/** Why a widget's most recent build gave up, and when — so the chat card can say
 *  what actually happened instead of guessing. */
export interface WidgetBuildFailure {
  reason: string
  at: number
  /** The AI provider failed on Nexow's side (its own AI account out of funds, rate limits,
   *  an outage): the card says so in the user's language, and that nothing was charged,
   *  instead of the provider's raw JSON — whose "your available credits" reads as the
   *  user's own credits. */
  aiUnavailable?: boolean
}

/** Provider-side trouble in a stored failure message (see server/widgetBuild/failures). */
const PROVIDER_TROUBLE = /credit balance is too low|exceeds your available credits|billing_error|insufficient.*quota|exceeded your current quota|overloaded|rate.?limit|\b(429|5\d\d)\b/i

/** A stored failure as the card shows it: the provider's own sentence out of a raw SDK
 *  error (`402 {"type":"error",…}`), or the flag that the provider was at fault. */
export function buildFailureFor(raw: string, at: number): WidgetBuildFailure | null {
  const text = raw.trim()
  if (!text) return null
  if (operatorFundsFailure(text) || PROVIDER_TROUBLE.test(text)) return { reason: '', at, aiUnavailable: true }
  const nested = /"message"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(text)
  let reason = text
  if (nested) {
    try {
      reason = JSON.parse(`"${nested[1]}"`) as string
    } catch {
      reason = nested[1]!
    }
  }
  reason = reason.replace(/\s+/g, ' ').trim()
  return { reason: reason.length > 300 ? `${reason.slice(0, 299)}…` : reason, at }
}

/**
 * How far back a terminal 'error' row is still worth reading.
 *
 * The thread's interrupted card is synthesized whenever a conversation ends on an
 * unanswered user turn, which can be true for days. Pairing that card with whatever
 * error the account last saw would attach an old build's reason to a new silence, so
 * the window is short AND the reason is only used when it post-dates the turn it
 * would explain (see decorateThread).
 */
const FAILURE_WINDOW_MS = 60 * 60_000

let channel: RealtimeChannel | null = null
// Which user the live channel is FILTERED on (account switches go A→B without
// passing through null — the useAppSignals rebind pattern).
let channelUserId: string | null = null
let refreshTimer: ReturnType<typeof setTimeout> | null = null
let channelSeq = 0
let resubTimer: ReturnType<typeof setTimeout> | null = null
let resubAttempt = 0
let unbindWake: (() => void) | null = null
let unbindVisible: (() => void) | null = null
let staleTimer: ReturnType<typeof setTimeout> | null = null
const RESUBSCRIBE_DELAYS_MS = [2_000, 5_000, 15_000, 30_000]

/**
 * How long a job row may go untouched before this device stops believing it is alive.
 *
 * An active job LOCKS the widget: useWidgetChat.send() no-ops while one is mirrored
 * (one turn at a time), and the panel shows "building in the background". That is
 * right while a build really is running — and a permanent lockout when it isn't. The
 * row is only ever cleared by something server-side reaching it, so a sweep that stops
 * claiming (which has happened: see the PostgREST `.or()`-on-UPDATE incident) strands
 * every in-flight build 'running' forever, and the user cannot type into their own
 * widget again for the rest of the account's life.
 *
 * The sweep runs every minute and re-leases at 180s, so a live job's row is touched
 * continuously; 15 minutes of total silence means nothing is coming. Deliberately far
 * beyond any healthy gap, because releasing the lock early risks the user paying for a
 * second turn alongside one that is genuinely still running.
 */
const STALE_BUILD_MS = 15 * 60_000

/**
 * Turns THIS device has already completed and durably committed.
 *
 * A job row is not marked 'done' when its stream closes — at that moment the only copy of
 * the result is still in this browser, so the route deliberately leaves the lease running
 * until the client acks (see api/widgets/generate.post.ts). Correct for durability, and
 * wrong for the composer: between the last streamed byte and the ack landing, `generating`
 * is false while the job is still 'running', which is precisely the shape of
 * `backgroundBuilding` — so every SUCCESSFUL build ended by locking the widget it had just
 * built. Usually for a second or two; and when the ack never went (ackTurn deliberately
 * skips it if the outbox flush fails) for the full lease plus a sweep re-run, with no Stop
 * to press and no way to type.
 *
 * Keying on the TURN rather than the job or the clock is what makes this exact: the client
 * knows which turn it finished, and a rescue of that same turn carries the same turn_id and
 * is idempotent server-side (persistBuildResult appends nothing). So a row this set matches
 * can never represent work whose result the user is still waiting for.
 */
const _settledTurns = new Set<string>()
/** Bounded: an authoring session runs many turns and this must not grow forever. Insertion
 *  order is Set's iteration order, so the oldest goes first. */
const SETTLED_TURNS_MAX = 50

/** Record that this device holds the result of `turnId`, so its job row stops gating the
 *  widget's composer whatever state the row is still in. */
export function markWidgetTurnSettled(turnId: string): void {
  if (!turnId) return
  _settledTurns.add(turnId)
  while (_settledTurns.size > SETTLED_TURNS_MAX) {
    const oldest = _settledTurns.values().next().value
    if (oldest === undefined) break
    _settledTurns.delete(oldest)
  }
}

/** Undo markWidgetTurnSettled: the turn is live again (Retry continuing a stopped build). */
export function unmarkWidgetTurnSettled(turnId: string): void {
  _settledTurns.delete(turnId)
}

/** The active-builds map alone (widget id → job), for consumers that only read —
 *  e.g. useWidgetChat deciding between "building in background" and "interrupted". */
export function useWidgetBuildState() {
  return useState<Record<string, ActiveWidgetBuild>>('nexow-widget-builds', () => ({}))
}

/**
 * The LIVE timeline of a continued build slice this tab is streaming (widget id → rows),
 * fed record by record from /api/widgets/jobs/:id/continue. Preferred over the row's
 * throttled `progress` while present, so the agents' cards move per token, not per
 * checkpoint. Cleared once the job leaves the active set.
 */
export function useWidgetBuildLive() {
  return useState<Record<string, WidgetTurnEvent[]>>('nexow-widget-build-live', () => ({}))
}

// ── Driving continued slices from this tab ──────────────────────────────────────────
//
// A long build hands over between slices (server/utils/widgetBuildJobs.ts). The sweep
// resumes it within a minute — but the tab that is looking at it can claim the next slice
// at once and stream it live, so there is no gap and (in dev, where no sweep runs) no
// stall. One driver per widget per tab; the claim is exclusive server-side, so two tabs or
// a tab and the sweep never both run a slice (the loser gets a 409 and just follows).

/**
 * A row PARKED for its next slice or a retry (server/utils/widgetBuildJobs.ts PARKED_PHASES):
 * status 'running' on a far-future lease so pre-slicing sweep code never takes it. It is
 * waiting, not working — quiet by design, so it is never dropped as stale, and it is due.
 */
export function isParkedBuild(b: { phase?: string | null }): boolean {
  return b.phase === 'continuing' || b.phase === 'retrying'
}

/** widget id → the slice being streamed here. */
const _driving = new Map<string, { jobId: string; controller: AbortController }>()
/** job id → recent drive failures, for backoff (the sweep covers anything we give up on). */
const _driveFailures = new Map<string, { n: number; at: number }>()
const DRIVE_BACKOFF_MS = [3_000, 15_000, 45_000, 120_000]
/** Slices one drive loop runs back to back before handing back to the refresh cycle. */
const MAX_DRIVEN_SLICES = 50

function driveBackoffOk(jobId: string): boolean {
  const f = _driveFailures.get(jobId)
  if (!f) return true
  const wait = DRIVE_BACKOFF_MS[Math.min(f.n - 1, DRIVE_BACKOFF_MS.length - 1)]!
  return Date.now() - f.at >= wait
}

function noteDriveFailure(jobId: string): void {
  const f = _driveFailures.get(jobId)
  _driveFailures.set(jobId, { n: (f?.n ?? 0) + 1, at: Date.now() })
  if (_driveFailures.size > 50) {
    const oldest = _driveFailures.keys().next().value
    if (oldest !== undefined) _driveFailures.delete(oldest)
  }
}

/** Is this tab streaming a continued slice of `widgetId`'s build right now? */
export function isDrivingWidgetBuild(widgetId: string): boolean {
  return _driving.has(widgetId)
}

/**
 * The last terminal build failure per widget, for the chat's error card.
 *
 * A settled job leaves the active map and the thread grows a retryable card — but the
 * ROW knows why it stopped ("did not finish inside the time limit") and nothing read
 * it, so every terminal outcome was reported as "the page probably closed mid-run".
 * For a build that timed out that is not merely vague, it is wrong in the one
 * direction that wastes the user's time: it sends them to check their connection
 * instead of telling them the request was too big for one turn.
 */
export function useWidgetBuildFailures() {
  return useState<Record<string, WidgetBuildFailure>>('nexow-widget-build-failures', () => ({}))
}

export function useWidgetBuildJobs() {
  const supabase = useSupabaseClient<Database>()
  const builds = useWidgetBuildState()
  const failures = useWidgetBuildFailures()
  const live = useWidgetBuildLive()

  /**
   * Any open tab drives, hidden or not. It used to be visible tabs only, and that was the
   * build that "hangs": the user glances at another tab while a slice hands over, the next
   * slice waits for the every-minute sweep (in `nuxt dev`, where no sweep runs, forever),
   * and coming back after a short glance is not a wake, so nothing re-checked. A hidden tab
   * only has its TIMERS throttled; the slice is one streamed fetch, which runs at full
   * speed. The claim is exclusive server-side, so several tabs (or a tab and the sweep)
   * never both run a slice — the losers get a 409 and follow.
   */
  function canDrive(): boolean {
    return import.meta.client && typeof document !== 'undefined'
  }

  /** Claim every build waiting for its next slice that nobody here is streaming yet. */
  function driveWaiting(): void {
    for (const [widgetId, b] of Object.entries(builds.value)) {
      if ((b.status === 'queued' || isParkedBuild(b)) && !_driving.has(widgetId) && driveBackoffOk(b.jobId)) drive(widgetId, b.jobId)
    }
  }

  /**
   * Claim and stream `jobId`'s next slice, then the next, until the turn finishes, fails,
   * or someone else holds it. Never throws; at most one per widget per tab.
   */
  function drive(widgetId: string, jobId: string): void {
    if (_driving.has(widgetId) || !canDrive()) return
    const controller = new AbortController()
    _driving.set(widgetId, { jobId, controller })
    void (async () => {
      let finished = false
      try {
        for (let i = 0; i < MAX_DRIVEN_SLICES && !controller.signal.aborted; i++) {
          const outcome = await driveSlice(widgetId, jobId, controller.signal)
          if (outcome === 'continue') continue
          finished = outcome === 'persisted'
          if (outcome === 'failed') noteDriveFailure(jobId)
          break
        }
      } finally {
        if (_driving.get(widgetId)?.controller === controller) _driving.delete(widgetId)
        // Rows of a stream that did not reach its end are not the truth — the job row is.
        if (!finished && live.value[widgetId]) {
          const next = { ...live.value }
          delete next[widgetId]
          live.value = next
        }
        const uid = channelUserId
        if (uid) scheduleRefresh(uid)
      }
    })()
  }

  /**
   * Retry a failed or stopped turn by CONTINUING its build: the server parks the job from the
   * checkpoint it kept — the conversation so far, every file written, the timeline — and this
   * tab mirrors it at once (the thread reads "building", painted with the saved rows) and
   * drives its next slice. Resolves false when there is nothing to continue (a BYOK turn, a
   * finished one, a row long gone, no network) — the caller then sends the request again.
   */
  async function resume(widgetId: string, turnId: string): Promise<boolean> {
    let out: { status?: string; jobId?: string; events?: WidgetTurnEvent[]; createdAt?: number }
    try {
      const res = await fetch('/api/widgets/jobs/resume', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ turnId })
      })
      if (!res.ok) return false
      out = await res.json() as typeof out
    } catch {
      return false
    }
    if ((out.status !== 'resumed' && out.status !== 'active') || !out.jobId) return false
    // A Stop marked this turn settled so its row could not lock the widget again; it is
    // being continued now, and every refresh has to see it.
    unmarkWidgetTurnSettled(turnId)
    const events = Array.isArray(out.events) ? out.events : []
    builds.value = {
      ...builds.value,
      [widgetId]: {
        jobId: out.jobId,
        status: 'running',
        phase: 'retrying',
        updatedAt: Date.now(),
        ...(typeof out.createdAt === 'number' ? { createdAt: out.createdAt } : {}),
        ...(events.length ? { events } : {})
      }
    }
    // A Retry is the user asking now: no backoff left over from an earlier failed drive.
    _driveFailures.delete(out.jobId)
    drive(widgetId, out.jobId)
    return true
  }

  /** Stop streaming a widget's slice (Stop pressed / the widget went away). The server
   *  side hands the turn over from its last round — or, after a cancel, ends it. */
  function stopDriving(widgetId: string): void {
    const d = _driving.get(widgetId)
    if (!d) return
    d.controller.abort()
    _driving.delete(widgetId)
  }

  /** One slice over /api/widgets/jobs/:id/continue → what to do next. */
  async function driveSlice(widgetId: string, jobId: string, signal: AbortSignal): Promise<'continue' | 'persisted' | 'busy' | 'failed'> {
    const open = deadlineSignal(signal, AI_STREAM_OPEN_MS)
    let res: Response
    try {
      res = await fetch(`/api/widgets/jobs/${encodeURIComponent(jobId)}/continue`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
        signal: open.signal
      })
    } catch {
      return 'failed'
    } finally {
      open.settle()
    }
    // Someone else runs this slice (the sweep, another tab) or it already settled: follow.
    if (res.status === 409 || res.status === 404) return 'busy'
    if (!res.ok || !res.body) return 'failed'

    // The live rows: seeded from what this tab already shows, replaced by the server's own
    // starting timeline (`snapshot`) the moment it arrives — then extended record by record.
    let recorder: TurnRecorder = seedRecorder(widgetId, live.value[widgetId] ?? builds.value[widgetId]?.events ?? [])
    const replayer = createActivityReplayer({
      recorder: () => recorder,
      onSnapshot: (events) => { recorder = seedRecorder(widgetId, events) }
    })
    const reader = stallGuarded(res.body.getReader(), AI_STREAM_BUILD_STALL_MS)
    const decoder = new TextDecoder()
    try {
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        replayer.feed(decoder.decode(value, { stream: true }))
      }
      replayer.feed(decoder.decode())
      replayer.end()
    } catch {
      return signal.aborted ? 'busy' : 'failed'
    }
    const o = replayer.outcome
    if (o.continued) return 'continue'
    if (o.persisted) return 'persisted'
    return 'failed'
  }

  /** A recorder writing into the live store for `widgetId`, starting from `events`. */
  function seedRecorder(widgetId: string, events: readonly WidgetTurnEvent[]): TurnRecorder {
    live.value = { ...live.value, [widgetId]: settledSeed(events) }
    return createTurnRecorder({ getEvents: () => live.value[widgetId] })
  }

  /**
   * Enforce STALE_BUILD_MS against the CLOCK rather than against the next realtime event.
   *
   * The staleness filter lived only inside refresh(), and refresh() only runs when
   * something wakes it: a postgres_changes event, a (re)subscribe, or a device wake. A job
   * stranded 'running' stops producing events BY DEFINITION — nothing touches the row, so
   * nothing notifies — which meant the one guard against a permanent lockout could only
   * fire if the thing it guards against had not happened. The mirrored job kept the
   * widget's composer disabled for the life of the tab, exactly as the comment above says
   * it must not.
   *
   * So: drop what has already expired and re-arm on the soonest remaining expiry. Purely
   * local — if a build really is still running elsewhere, the next event re-mirrors it.
   */
  function pruneStale(): void {
    if (staleTimer) {
      clearTimeout(staleTimer)
      staleTimer = null
    }
    const entries = Object.entries(builds.value)
    if (!entries.length) return
    const now = Date.now()
    // A row whose timestamp did not parse has no measurable silence — leave it to the
    // server-side settle rather than reaping it on a guess.
    const expired = (b: ActiveWidgetBuild) => !isParkedBuild(b) && Number.isFinite(b.updatedAt) && now - b.updatedAt > STALE_BUILD_MS
    const live = entries.filter(([, b]) => !expired(b))
    if (live.length !== entries.length) builds.value = Object.fromEntries(live)

    let soonest = Infinity
    for (const [, b] of live) {
      if (!isParkedBuild(b) && Number.isFinite(b.updatedAt)) soonest = Math.min(soonest, b.updatedAt + STALE_BUILD_MS - now)
    }
    if (!Number.isFinite(soonest)) return
    staleTimer = setTimeout(() => {
      staleTimer = null
      pruneStale()
    }, Math.max(1_000, soonest))
  }

  /**
   * Terminal build failures recent enough to still explain a card, or [] if they can't
   * be read.
   *
   * Total by contract. This is diagnostics: it turns "Build interrupted" into "this
   * build did not finish inside the time limit". Nothing about the composer, the lock
   * or the thread depends on it, so a rejection here must never reach refresh() —
   * where it would take the ACTIVE-set update down with it and leave every widget
   * mirroring a stale build state.
   */
  async function recentFailures(userId: string): Promise<{
    widget_id: string
    error: string | null
    /** What the build's last failing slice saved on its checkpoint. The only reason a
     *  CANCELLED row has: a build that kept failing until it was stopped (or replaced by
     *  the next message) used to explain itself as "the page probably closed". */
    failure?: string | null
    turn_id: string | null
    updated_at: string
  }[]> {
    try {
      const { data, error } = await supabase
        .from('widget_build_jobs')
        .select('widget_id, error, turn_id, updated_at, failure:payload->resume->failure->>message')
        .eq('user_id', userId)
        .in('status', ['error', 'cancelled'])
        .gte('updated_at', new Date(Date.now() - FAILURE_WINDOW_MS).toISOString())
        .order('updated_at', { ascending: true })
      return error ? [] : (data ?? [])
    } catch {
      return []
    }
  }

  async function refresh(userId: string): Promise<void> {
    // Never hit PostgREST with an unhydrated identity (`user_id=eq.undefined` → 400).
    if (!userId) return
    // Two queries rather than one `.or()`: the active set gates the composer and must
    // never be held up by (or lost to) the recent-failures read. They run concurrently,
    // and the failures half is wrapped so it can only ever ADD an explanation — the
    // active set is what decides whether a widget is locked, and it must survive a
    // backend (or a test double) that cannot serve the second query at all.
    const [{ data, error }, failed] = await Promise.all([
      supabase
        .from('widget_build_jobs')
        .select('id, widget_id, status, phase, turn_id, updated_at, created_at, progress, pending_tool')
        .eq('user_id', userId)
        .in('status', ['queued', 'running']),
      recentFailures(userId)
    ])
    if (error || !data || channelUserId !== userId) return
    const now = Date.now()

    // Newest wins per widget: the rows arrive oldest-first, so a later failure simply
    // overwrites an earlier one. A turn this device already settled is skipped — its
    // result is committed here and no card is coming for it.
    const nextFailures: Record<string, WidgetBuildFailure> = {}
    for (const row of failed) {
      if (row.turn_id && _settledTurns.has(row.turn_id)) continue
      const at = Date.parse(row.updated_at)
      const failure = buildFailureFor(row.error ?? row.failure ?? '', Number.isFinite(at) ? at : now)
      if (failure) nextFailures[row.widget_id] = failure
      // A newer row that explains nothing (a clean Stop) must not inherit an older reason.
      else delete nextFailures[row.widget_id]
    }
    failures.value = nextFailures

    const next: Record<string, ActiveWidgetBuild> = {}
    for (const row of data) {
      // This turn already finished HERE and its result is committed — the row is just
      // waiting for its ack (or being re-run by a sweep, which will append nothing). Either
      // way there is nothing left for the user to wait for, so it must not lock the widget.
      if (row.turn_id && _settledTurns.has(row.turn_id)) continue
      const updatedAt = Date.parse(row.updated_at)
      // A row nothing has touched in STALE_BUILD_MS is not a build in progress, it is a
      // job the server side stopped servicing — and mirroring it would keep the widget
      // locked with a "building…" card that never resolves. Dropping it here only
      // releases THIS device's lock; if the sweep does eventually finish the turn, the
      // result still arrives through replication (and persistBuildResult is idempotent
      // on the turn id, so nothing duplicates).
      if (!isParkedBuild(row) && Number.isFinite(updatedAt) && now - updatedAt > STALE_BUILD_MS) continue
      const createdAt = Date.parse((row as { created_at?: string }).created_at ?? '')
      const progress = parseProgress((row as { progress?: unknown }).progress)
      const pendingTool = (row as { pending_tool?: unknown }).pending_tool
      next[row.widget_id] = {
        jobId: row.id,
        status: row.status as 'queued' | 'running',
        phase: row.phase,
        updatedAt,
        ...(Number.isFinite(createdAt) ? { createdAt } : {}),
        ...(progress ? { events: progress.events, progressAt: progress.at } : {}),
        ...(isPendingBrowserTool(pendingTool) && typeof pendingTool.result !== 'string' ? { pendingTool } : {})
      }
    }
    builds.value = next
    // A live stream's rows outlive nothing: once its job left the active set, the settled
    // turn (arriving through replication) is what the thread shows.
    const liveRows = live.value
    if (Object.keys(liveRows).some((w) => !next[w] && !_driving.has(w))) {
      live.value = Object.fromEntries(Object.entries(liveRows).filter(([w]) => next[w] || _driving.has(w)))
    }
    // A build WAITING for its next slice: claim it from here and stream it (see drive()).
    driveWaiting()
    // Arm the clock for whatever is left: this refresh is the last thing guaranteed to
    // happen for a job that goes on to strand itself.
    pruneStale()
  }

  // Coalesce event bursts (claim + phase updates land close together). While a build
  // is active its progress checkpoints land every ~1.5 s, so the refetch is held to at
  // most one per second — the rows repaint in near-realtime without a fetch per event.
  function scheduleRefresh(userId: string): void {
    if (refreshTimer) return
    const active = Object.keys(builds.value).length > 0
    refreshTimer = setTimeout(() => {
      refreshTimer = null
      void refresh(userId)
    }, active ? 1_000 : 200)
  }

  /**
   * Subscribe the build-jobs feed with the survival kit the other sync channels have.
   *
   * This channel decides whether a widget looks like it is BUILDING. Left bare, a
   * socket that died while the phone was backgrounded never came back, and `builds`
   * froze at whatever it last saw: either every later build was invisible, or a
   * finished one span forever. The unique topic per subscribe matters too —
   * removeChannel is fire-and-forget, so re-subscribing under the old fixed topic
   * collided with the channel still tearing down.
   */
  function subscribe(userId: string): void {
    const ch = supabase
      .channel(`widget-builds:${userId}:${++channelSeq}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'widget_build_jobs', filter: `user_id=eq.${userId}` },
        () => scheduleRefresh(userId)
      )
    channel = ch
    ch.subscribe((status) => {
      // Generation guard: the final CLOSED delivered to a replaced channel must not
      // tear down its healthy successor.
      if (channelUserId !== userId || channel !== ch) return
      if (status === 'SUBSCRIBED') {
        resubAttempt = 0
        // Gap recovery: whatever changed while the socket was down comes in via the
        // refetch on (re)subscribe.
        void refresh(userId)
        return
      }
      if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
        scheduleResubscribe(userId)
      }
    })
  }

  function scheduleResubscribe(userId: string): void {
    if (resubTimer || channelUserId !== userId) return
    const delay = RESUBSCRIBE_DELAYS_MS[Math.min(resubAttempt, RESUBSCRIBE_DELAYS_MS.length - 1)]!
    resubAttempt++
    resubTimer = setTimeout(() => {
      resubTimer = null
      if (channelUserId !== userId) return
      rebind(userId)
    }, delay)
  }

  function rebind(userId: string): void {
    const old = channel
    channel = null
    if (old) void supabase.removeChannel(old)
    subscribe(userId)
  }

  function start(userId: string): void {
    // Auth not hydrated yet — the plugin will call again once the id exists.
    if (!userId) return
    if (channel && channelUserId === userId) return
    if (channel) stop()
    channelUserId = userId
    void refresh(userId)
    subscribe(userId)
    // Wake: a thawed device re-reads the active jobs immediately and rejoins a dead
    // channel, instead of waiting out a heartbeat and a frozen backoff timer while
    // showing a build state that stopped being true hours ago.
    unbindWake?.()
    unbindWake = onWake(() => {
      if (channelUserId !== userId) return
      void refresh(userId)
      const state = (channel as unknown as { state?: string } | null)?.state
      if (state === 'joined' || state === 'joining') return
      if (resubTimer) {
        clearTimeout(resubTimer)
        resubTimer = null
      }
      resubAttempt = 0
      rebind(userId)
    })
    // Back on the tab after even a short glance away: a hand-over that slipped through
    // (a backoff that has since run out) is claimed now, not at the next sweep.
    unbindVisible?.()
    if (import.meta.client && typeof document !== 'undefined') {
      const onVisible = () => {
        if (document.visibilityState === 'visible' && channelUserId === userId) driveWaiting()
      }
      document.addEventListener('visibilitychange', onVisible)
      unbindVisible = () => document.removeEventListener('visibilitychange', onVisible)
    }
  }

  function stop(): void {
    if (refreshTimer) {
      clearTimeout(refreshTimer)
      refreshTimer = null
    }
    if (resubTimer) {
      clearTimeout(resubTimer)
      resubTimer = null
    }
    if (staleTimer) {
      clearTimeout(staleTimer)
      staleTimer = null
    }
    resubAttempt = 0
    unbindWake?.()
    unbindWake = null
    unbindVisible?.()
    unbindVisible = null
    if (channel) {
      void supabase.removeChannel(channel)
      channel = null
    }
    channelUserId = null
    for (const w of [..._driving.keys()]) stopDriving(w)
    builds.value = {}
    live.value = {}
    // Failures are per-account too: an account switch that carried the previous
    // account's build errors would explain one user's silence with another's.
    failures.value = {}
  }

  return { builds, failures, live, start, stop, refresh, drive, stopDriving, resume }
}

/**
 * Stop ONE agent of a widget's build team. A team running in this tab (the user's own
 * key) stops at once; a build on the server is stopped through its job (any device).
 * True when the stop was taken.
 */
export async function stopBuildLane(widgetId: string, laneId: string): Promise<boolean> {
  if (stopLocalLaneIn(widgetLaneScope(widgetId), laneId)) return true
  const jobId = useWidgetBuildState().value[widgetId]?.jobId
  if (!jobId) return false
  try {
    const res = await fetch(`/api/widgets/jobs/${encodeURIComponent(jobId)}/lanes/${encodeURIComponent(laneId)}/stop`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}'
    })
    return res.ok
  } catch {
    return false
  }
}
