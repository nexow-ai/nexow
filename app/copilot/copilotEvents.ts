// The one reducer that turns the agent loop's LoopEvents into the timeline of
// CopilotEvents an assistant turn carries — shared by the browser (where the target
// array is Vue-reactive and paints live) and the server run engine (where it builds
// the checkpointed progress and the settled turn). One implementation, so a turn
// recorded on the server is indistinguishable from one recorded in the tab.
//
// Mutation is IN PLACE on purpose: the browser hands in the live reactive `events`
// array of the streaming message, and per-token delta painting stays a string append
// on one reactive object rather than a whole-array reassignment.

import type { LoopEvent } from './copilotAgentLoop'
import { copilotToolKind, copilotToolTitle } from './copilotTools'
import { copilotUid, type CopilotCrew, type CopilotCrewLane, type CopilotCrewOp, type CopilotEvent, type CopilotToolProgress } from './copilotTypes'
import { isLaneSettled } from '~/crew/crewTypes'
import { addUsage, zeroUsage, type TokenUsage } from '~/codegen/usage'

export interface CopilotEventRecorder {
  onEvent: (ev: LoopEvent) => void
  /** Live patch from a running tool (see makeCopilotExecutor hooks). */
  onProgress: (toolUseId: string, patch: CopilotToolProgress) => void
  /** A crew operation on the `run_agents` step `toolUseId` (see CopilotCrewOp). */
  onCrew: (toolUseId: string, op: CopilotCrewOp) => void
}

/** The board's one-line "current step" — kept short so a row never wraps. */
const LIVE_MAX_CHARS = 140

function liveLine(text: string): string {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean)
  const last = lines.at(-1) ?? ''
  return last.length > LIVE_MAX_CHARS ? `${last.slice(0, LIVE_MAX_CHARS - 1)}…` : last
}

/** What a lane's tool call reads like on its board row: the command plus its subject. */
function liveToolLine(name: string, input: Record<string, unknown>): string {
  const subject = [input.query, input.prompt, input.symbol, input.sql, input.title, input.widgetId]
    .find((v) => typeof v === 'string' && v.trim()) as string | undefined
  return liveLine(subject ? `${copilotToolTitle(name)} · ${subject}` : copilotToolTitle(name))
}

/**
 * Build a recorder over `getEvents()` — the array to append to / mutate. It is a
 * getter (not the array itself) so the browser can resolve the live message's array
 * on every event; a caller with a plain array just returns it.
 *
 * `seed` pre-registers tool/search steps that already exist in the array (a resumed
 * server run picks up a checkpoint) so a late `tool-result` for one of them finds
 * its step instead of minting a duplicate.
 */
export function createCopilotEventRecorder(getEvents: () => CopilotEvent[] | undefined): CopilotEventRecorder {
  const byKey = new Map<string, string>() // blockKey/toolUseId → event id
  // Progress patches can arrive before the tool-run event has created the step
  // (the executor is called synchronously after tool-run, but a fake/test client
  // or a future reorder must not lose the binding) — so they're replayed on create.
  const pendingProgress = new Map<string, CopilotToolProgress>()

  for (const e of getEvents() ?? []) {
    if (e.type === 'tool' || e.type === 'search') byKey.set(e.useId, e.id)
  }

  function applyProgress(e: CopilotEvent | undefined, patch: CopilotToolProgress) {
    if (e?.type !== 'tool') return
    if (patch.build) e.build = patch.build
    if (patch.ask) e.ask = patch.ask
    if (patch.browserCall === null) delete e.browserCall
    else if (patch.browserCall) e.browserCall = patch.browserCall
  }

  function push(ev: CopilotEvent) {
    getEvents()?.push(ev)
  }
  function find(eventId: string): CopilotEvent | undefined {
    return getEvents()?.find((e) => e.id === eventId)
  }
  function ensureStep(mapKey: string, make: () => CopilotEvent): CopilotEvent | undefined {
    let e = find(byKey.get(mapKey) ?? '')
    if (!e) {
      e = make()
      byKey.set(mapKey, e.id)
      push(e)
      const queued = pendingProgress.get(mapKey)
      if (queued) {
        pendingProgress.delete(mapKey)
        applyProgress(find(e.id), queued)
      }
    }
    return e
  }

  function onProgress(toolUseId: string, patch: CopilotToolProgress) {
    const e = find(byKey.get(toolUseId) ?? '')
    if (e) applyProgress(e, patch)
    else pendingProgress.set(toolUseId, patch)
  }

  // ── Crews ─────────────────────────────────────────────────────────────
  // Each lane gets its own recorder over its own `events`, so a lane's timeline is
  // recorded by exactly this reducer — the drawer renders it with the same item
  // component as the main turn.
  const laneRecorders = new Map<string, CopilotEventRecorder>()
  const pendingCrewOps = new Map<string, CopilotCrewOp[]>()

  function crewOf(toolUseId: string): CopilotCrew | undefined {
    const e = find(byKey.get(toolUseId) ?? '')
    return e?.type === 'tool' ? e.crew : undefined
  }
  function laneOf(crew: CopilotCrew | undefined, laneId: string): CopilotCrewLane | undefined {
    return crew?.lanes.find((l) => l.id === laneId)
  }
  function laneRecorder(toolUseId: string, laneId: string): CopilotEventRecorder {
    let r = laneRecorders.get(laneId)
    if (!r) {
      r = createCopilotEventRecorder(() => laneOf(crewOf(toolUseId), laneId)?.events)
      laneRecorders.set(laneId, r)
    }
    return r
  }

  function onCrew(toolUseId: string, op: CopilotCrewOp) {
    const step = find(byKey.get(toolUseId) ?? '')
    if (step?.type !== 'tool') {
      // The step is created by tool-run, which precedes the crew; queue defensively.
      const q = pendingCrewOps.get(toolUseId) ?? []
      q.push(op)
      pendingCrewOps.set(toolUseId, q)
      return
    }
    if (op.op === 'start') {
      // A resumed run re-sends 'start' with the lanes it is keeping: replace wholesale,
      // and forget recorders bound to lanes that no longer exist.
      step.crew = op.crew
      laneRecorders.clear()
      return
    }
    const crew = step.crew
    if (!crew) return
    if (op.op === 'end') {
      crew.endedAt = op.endedAt
      return
    }
    const lane = laneOf(crew, op.lane)
    if (!lane) return
    if (op.op === 'meta') {
      Object.assign(lane, op.meta)
      return
    }
    if (op.op === 'progress') {
      laneRecorder(toolUseId, op.lane).onProgress(op.useId, op.patch)
      const build = op.patch.build
      if (build) {
        const widgets = lane.widgets ?? (lane.widgets = [])
        const known = widgets.find((w) => w.id === build.widgetId)
        if (known) known.title = build.title ?? known.title
        else widgets.push({ id: build.widgetId, title: build.title })
      }
      return
    }
    // op.op === 'event'
    const ev = op.ev
    laneRecorder(toolUseId, op.lane).onEvent(ev)
    switch (ev.kind) {
      case 'tool-run':
        lane.toolCount = (lane.toolCount ?? 0) + 1
        lane.live = liveToolLine(ev.name, ev.input)
        break
      case 'search-start':
        lane.toolCount = (lane.toolCount ?? 0) + 1
        lane.live = liveLine(`web.search${ev.query ? ` · ${ev.query}` : ''}`)
        break
      case 'text-delta':
      case 'thinking-delta': {
        const kind = ev.kind === 'text-delta' ? 'text' : 'thinking'
        const e = [...lane.events].reverse().find((x) => x.type === kind)
        if (e && (e.type === 'text' || e.type === 'thinking')) {
          const line = liveLine(e.text.slice(-400))
          if (line) lane.live = line
        }
        break
      }
    }
  }

  function flushCrewOps(toolUseId: string) {
    const q = pendingCrewOps.get(toolUseId)
    if (!q) return
    pendingCrewOps.delete(toolUseId)
    for (const op of q) onCrew(toolUseId, op)
  }

  function onEvent(ev: LoopEvent) {
    switch (ev.kind) {
      case 'thinking-start': {
        const id = copilotUid()
        byKey.set(ev.blockKey, id)
        push({ id, type: 'thinking', text: '', done: false })
        break
      }
      case 'thinking-delta': {
        const e = find(byKey.get(ev.blockKey) ?? '')
        if (e?.type === 'thinking') e.text += ev.delta
        break
      }
      case 'thinking-stop': {
        const e = find(byKey.get(ev.blockKey) ?? '')
        if (e?.type === 'thinking') e.done = true
        break
      }
      case 'text-start': {
        const id = copilotUid()
        byKey.set(ev.blockKey, id)
        push({ id, type: 'text', text: '', done: false })
        break
      }
      case 'text-delta': {
        const e = find(byKey.get(ev.blockKey) ?? '')
        if (e?.type === 'text') e.text += ev.delta
        break
      }
      case 'text-stop': {
        const e = find(byKey.get(ev.blockKey) ?? '')
        if (e?.type === 'text') e.done = true
        break
      }
      case 'search-start': {
        const id = copilotUid()
        byKey.set(ev.toolUseId, id)
        push({ id, type: 'search', useId: ev.toolUseId, query: ev.query, status: 'running', startedAt: Date.now() })
        break
      }
      case 'search-result': {
        const e = ensureStep(ev.toolUseId, () => ({ id: copilotUid(), type: 'search', useId: ev.toolUseId, query: ev.query, status: 'running', startedAt: Date.now() }))
        if (e?.type === 'search') {
          e.results = ev.results
          e.error = ev.error
          e.status = ev.error ? 'error' : 'done'
        }
        break
      }
      case 'tool-start': {
        ensureStep(ev.toolUseId, () => ({ id: copilotUid(), type: 'tool', useId: ev.toolUseId, name: ev.name, kind: copilotToolKind(ev.name), title: copilotToolTitle(ev.name), status: 'running', startedAt: Date.now() }))
        break
      }
      case 'tool-run': {
        const e = ensureStep(ev.toolUseId, () => ({ id: copilotUid(), type: 'tool', useId: ev.toolUseId, name: ev.name, kind: copilotToolKind(ev.name), title: copilotToolTitle(ev.name), status: 'running', startedAt: Date.now() }))
        if (e?.type === 'tool') e.input = ev.input
        flushCrewOps(ev.toolUseId)
        break
      }
      case 'tool-result': {
        const e = ensureStep(ev.toolUseId, () => ({ id: copilotUid(), type: 'tool', useId: ev.toolUseId, name: ev.name, kind: copilotToolKind(ev.name), title: copilotToolTitle(ev.name), status: 'running', startedAt: Date.now() }))
        if (e?.type === 'tool') {
          e.resultText = ev.result.content
          e.meta = ev.result.meta
          e.status = ev.result.isError ? 'error' : 'done'
          e.durationMs = Date.now() - e.startedAt
        }
        break
      }
      case 'refusal': {
        push({ id: copilotUid(), type: 'refusal', text: ev.explanation })
        break
      }
    }
  }

  return { onEvent, onProgress, onCrew }
}

/**
 * Close every step still 'running' in a timeline that is being settled — a turn that
 * ended (error, cancel, interruption) must not leave a spinner behind. Steps become
 * 'error'; open thinking/text blocks are marked done. Returns a NEW array.
 */
export function settleOpenSteps(events: CopilotEvent[]): CopilotEvent[] {
  return events.map((e) => {
    if (e.type === 'tool' && e.crew) {
      const settled = { ...e, crew: settleCrew(e.crew) }
      return settled.status === 'running' ? { ...settled, status: 'error' as const } : settled
    }
    if ((e.type === 'tool' || e.type === 'search') && e.status === 'running') return { ...e, status: 'error' as const }
    if ((e.type === 'thinking' || e.type === 'text') && e.done === false) return { ...e, done: true }
    return e
  })
}

/** A crew that is being settled: every lane still waiting or working is stopped. */
function settleCrew(crew: CopilotCrew): CopilotCrew {
  const now = Date.now()
  return {
    ...crew,
    endedAt: crew.endedAt ?? now,
    lanes: crew.lanes.map((l) =>
      isLaneSettled(l.status)
        ? { ...l, events: settleOpenSteps(l.events ?? []) }
        : { ...l, status: 'stopped' as const, endedAt: l.endedAt ?? now, events: settleOpenSteps(l.events ?? []) }
    )
  }
}

/**
 * The timeline a RESUMED run starts from: everything a checkpoint recorded up to the
 * last completed round. Steps still running at the checkpoint belonged to the round
 * that was cut off, and the resume regenerates that round — so they are dropped
 * rather than shown twice (once dead, once live). Open text/thinking blocks of that
 * round go the same way.
 */
export function eventsForResume(events: CopilotEvent[], keep?: ReadonlySet<string>): CopilotEvent[] {
  return events
    .filter((e) => {
      // A pending crew step the resume re-executes is KEPT, so its finished lanes stay
      // on screen while the unfinished ones continue.
      if (e.type === 'tool' && e.status === 'running' && keep?.has(e.useId)) return true
      if ((e.type === 'tool' || e.type === 'search') && e.status === 'running') return false
      if ((e.type === 'thinking' || e.type === 'text') && e.done === false) return false
      return true
    })
    .map((e) =>
      e.type === 'tool' && e.crew && keep?.has(e.useId)
        ? { ...e, crew: { ...e.crew, lanes: e.crew.lanes.map((l) => ({ ...l, events: eventsForResume(l.events ?? []) })) } }
        : e
    )
}

// ───────────────────────────── storage bounds ────────────────────────────

const STORED_LANE_THINKING_CHARS = 400
const STORED_LANE_RESULT_CHARS = 600

/**
 * A copy of `events` fit for a checkpoint or the conversation doc: every crew lane's
 * timeline keeps its shape, but reasoning text, tool results and tool `meta` are cut —
 * eight lanes of full tool payloads would swell the one replicated conversation doc and
 * the realtime row. Live painting streams the full text; only the stored copy is cut.
 * Events without a crew are returned as-is (same object).
 */
export function compactCrewEvents(events: CopilotEvent[]): CopilotEvent[] {
  if (!events.some((e) => e.type === 'tool' && e.crew)) return events
  return events.map((e) => {
    if (e.type !== 'tool' || !e.crew) return e
    return {
      ...e,
      crew: {
        ...e.crew,
        lanes: e.crew.lanes.map((l) => ({
          ...l,
          events: (l.events ?? []).map((le) => {
            if (le.type === 'thinking') return le.text.length > STORED_LANE_THINKING_CHARS ? { ...le, text: `${le.text.slice(0, STORED_LANE_THINKING_CHARS)}…` } : le
            if (le.type === 'tool') {
              const { meta: _meta, ...rest } = le
              const text = rest.resultText ?? ''
              return { ...rest, resultText: text.length > STORED_LANE_RESULT_CHARS ? `${text.slice(0, STORED_LANE_RESULT_CHARS)}…` : text }
            }
            return le
          })
        }))
      }
    }
  })
}

/** What a turn's crew lanes spent in total (they run on CREW_MODEL, apart from the
 *  director's own usage, so they are recorded as their own usage row). */
export function crewUsageOf(events: CopilotEvent[] | undefined): TokenUsage | undefined {
  let total: TokenUsage | undefined
  for (const e of events ?? []) {
    if (e.type !== 'tool' || !e.crew) continue
    for (const lane of e.crew.lanes) {
      if (lane.usage) total = addUsage(total ?? zeroUsage(), lane.usage)
    }
  }
  return total
}
