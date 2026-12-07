// One SLICE of a durable build: the same agentic chat turn the generate route runs, resumed
// from the job's checkpoint, ending in a persisted turn or a hand-over to the next slice.
// See server/utils/widgetBuildJobs.ts.

import { createLaneStops } from '~/crew/crewStops'
import type { WidgetVersion } from '~/widgets/db'
import { WIDGET_CHAT_SYSTEM, buildVerifierLint } from '../../app/codegen/widgetPrompt'
import { CHAT_MAX_ROUNDS, CHAT_SLICE_ROUNDS, LoopYield, runWidgetToolLoop, SUBAGENT_ROUND_BUDGET, WIDGET_CHAT_TOOLS, WEB_SEARCH_TOOL, type ChatTurn, type LoopCheckpoint } from '../../app/codegen/widgetToolLoop'
import { boundToolInput, capTurnEvents, createTurnRecorder, type ToolCallContext, type ToolExecution } from '../../app/codegen/turnEvents'
import { TOOL_RESULT_WIRE_CHARS, toolInputLabel } from '../../app/codegen/activity'
import { CodegenOutputTruncatedError } from '../../app/codegen/credits'
import { createProgressPump } from '../utils/widgetBuildProgress'
import { formatProbeFailure, formatProbeResult, probeRequestFrom, unprobedHttpUrls, unprobedTreeWarning, writeWidgetToolResult } from '../../app/codegen/probe'
import { openHttpFetch } from '../utils/openHttp'
import { changeMeta, createRepoDraft, isRepoTool } from '../../app/codegen/repoDraft'
import { ENTRY_PATH, entryCode, scannableCode, versionFiles, type WidgetFile } from '../../app/widgets/files'
import { CODEGEN_MAX_TOKENS, buildJobReasoning, codegenMinOutputTokens, turnModel } from '../../app/codegen/config'
import { addUsage, zeroUsage } from '../../app/codegen/usage'
import { loadServerDoc } from '../utils/connectionDocs'
import { loadServerPublicApiDirectory } from '../utils/publicApiDirectory'
import { formatApiSearchResults, searchPublicApis } from '../../app/codegen/publicApiSearch'
import { openCreditGateForUser, estimateTokens } from '../utils/billing/credits'
import { WIDGET_BUILD_TIMEOUT_MS, buildEffortOverride, buildModelOverride, buildPlannerEnabled, chatInputChars, widgetBuildStallMs } from '../utils/requestGuards'
import { preflightBackend } from '../utils/widgetApps/preflight'
import { chooseEngine } from '../utils/widgetApps/engine'
import { isGreenfieldTree } from '../../app/codegen/turnPlanner'
import { parseTeamMode, teamReserveOutputTokens } from '../../app/codegen/teamMode'
import { createTurnTimer } from '../../app/codegen/turnTimings'
import type { WidgetApiSpec } from '~/widgets/apiSpec'
import { BROWSER_TOOL_TIMEOUT_RESULT } from '~/codegen/replTool'
import { pollLaneStops } from '../utils/crewLaneStops'
import type { BuildCheckpoint, BuildRunOutcome, Db, ExecuteBuildOptions, JobRow, WidgetBuildPayload } from './types'
import { CheckpointWriteError, createCheckpointWriter, freshLoopCheckpoint, isBuildCheckpoint, makeBuildCheckpoint } from './checkpoint'
import { BUILD_MAX_REPAIR_ROUNDS, ESCALATE_AFTER_IDLE_SLICES, buildHoldTtlSeconds, createSliceBudget, createStallWatch, reportTurnTimings, resumeNoteFor, withBackendsOffNote } from './slicePolicy'
import { jobWasCancelled, markJobCancelled, markJobError, pushPhase, pushProgress, requeueContinuation, startLeaseHeartbeat } from './jobs'
import { copilotBuildParentCancelled } from '../utils/copilotBuildCancellation'
import { finishGenerationResult, readWidgetDoc } from './persist'
import { platformAiKey, platformClient } from '../utils/platformAi'
import { resolveNexowModel } from '~/ai/models'

const MAX_DOC_CHARS = 16000

/**
 * Run one SLICE of a durable job: credit gate → the same chat tool loop the route runs,
 * resumed from the job's checkpoint when it has one → either the finished turn persisted
 * into user_docs (job 'done'), or a hand-over to the next slice. Throws on failure; the
 * sweep decides between requeue and terminal error by attempt count.
 */
export async function executeBuildJob(db: Db, job: JobRow, opts: ExecuteBuildOptions = {}): Promise<BuildRunOutcome> {
  opts.signal?.throwIfAborted()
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

  if(await copilotBuildParentCancelled(db,job.user_id,payload.copilotRunId)) {
    await markJobCancelled(db,job.id)
    return {status:'stopped',reason:'cancelled'}
  }

  // A deleted widget must not be resurrected by a straggler build.
  const doc = await readWidgetDoc(db, job.user_id, job.widget_id)
  if (doc === null) {
    await markJobError(db, job.id, 'widget deleted')
    return { status: 'stopped', reason: 'widget deleted' }
  }

  const resume = isBuildCheckpoint(payload.resume) ? payload.resume : null

  const apiKey = platformAiKey()
  if (!apiKey) throw new Error('AI platform key not configured (set NUXT_OPENROUTER_API_KEY)')

  const { model, billingModel, speed } = turnModel(
    buildModelOverride() ?? resolveNexowModel(payload.model),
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
  // The stored tree is also what the TURN started from, whatever its earlier slices wrote.
  const turnStartFiles = versionFiles(await activeVersionForJob(db, job))
  const seedFiles = resume?.files ?? turnStartFiles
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
    // The widget's Stats tab files this slice's spend under it.
    activity: { widgetId: job.widget_id, kind: 'build-slice' },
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
  if(opts.signal?.aborted) ac.abort()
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
  let checkingCancellation=false
  const isCancelled=async()=>{
    if(await copilotBuildParentCancelled(db,job.user_id,payload.copilotRunId)) {
      await markJobCancelled(db,job.id)
      return true
    }
    return jobWasCancelled(db,job.id)
  }
  const pollCancelled = () => {
    if(checkingCancellation)return
    checkingCancellation=true
    void isCancelled().then((c) => {
      if (c && !cancelledByUser) {
        cancelledByUser = true
        ac.abort()
      }
    }).catch(()=>{ac.abort()}).finally(()=>{checkingCancellation=false})
  }
  const parentCancellationPoll=payload.copilotRunId ? setInterval(pollCancelled,1000) : null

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
      requireDesign: greenfield,
      client: platformClient(apiKey) as never,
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
        preflight: (files) => preflightBackend({ files, env: jobEnv, runId: job.id }),
        baseline: turnStartFiles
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
    if (cancelledByUser || (await isCancelled())) {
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
    if(parentCancellationPoll)clearInterval(parentCancellationPoll)
    stopPolling()
    clearTimeout(timeout)
    stall.stop()
    opts.signal?.removeEventListener('abort', onCallerAbort)
  }
}
