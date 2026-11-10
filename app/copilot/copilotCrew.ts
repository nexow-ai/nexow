// The Copilot crew engine: the director's `run_agents` call, run as up to MAX_CREW
// parallel sub-agent sessions. Shared by the browser (the user's own key) and the
// durable server run, like copilotAgentLoop — transport-agnostic, SDK-free, and every
// side effect injected, so it runs against a fake client in tests.
//
// Each lane is ONE runCopilotAgentLoop call with its own brief, tools, transcript,
// credit gate and stop signal. Lanes report through CopilotCrewOps (the caller records
// them onto the director's run_agents step and streams them to the board), and the
// engine returns ONE tool result: every lane's report, for the director to read.
//
// Lanes share one system prompt and tool list on one model, and start behind a stagger
// gate, so lane 0's prompt-cache write serves the rest (see ~/crew/crewGate.ts).

import type {
  AnthropicLike,
  LoopEvent,
  MessageParam,
  ServerToolSpec,
  ToolDef,
  ToolExecutor,
  ToolResult
} from './copilotAgentLoop'
import { runCopilotAgentLoop } from './copilotAgentLoop'
import {
  CREW_LANE_MAX_ROUNDS,
  CREW_REPORT_MAX_CHARS,
  crewLaneBrief,
  type CopilotTuning
} from './copilotContract'
import { parseCrewInput } from './copilotTools'
import type { CopilotCrew, CopilotCrewLane, CopilotCrewOp, CopilotToolProgress } from './copilotTypes'
import { createStaggerGate } from '~/crew/crewGate'
import { isLaneSettled, laneId as makeLaneId, type CrewLaneStatus } from '~/crew/crewTypes'
import { addUsage, zeroUsage, type TokenUsage } from '~/codegen/usage'

/** What a resumed crew knows about one lane (the run checkpoint's crew section). */
export interface CrewLaneCheckpoint {
  status: CrewLaneStatus
  /** The lane loop's transcript at its last completed round. */
  transcript?: MessageParam[]
  rounds?: number
  report?: string
  usage?: TokenUsage
}

/** One lane's credit hold (server runs). */
export interface CrewLaneGate {
  /** max_tokens the hold can pay for. */
  maxTokens: number
  /** Settle what the lane spent; returns the credits charged when known. */
  finish: (usage: TokenUsage, outChars: number) => Promise<number | undefined>
}

export interface RunCopilotCrewOptions {
  /** The director's run_agents tool_use id; lane ids derive from it. */
  toolUseId: string
  input: Record<string, unknown>
  client: AnthropicLike
  model: string
  tuning: CopilotTuning
  /** The shared lane system prompt (cache-controlled blocks). */
  system: unknown
  serverTools: ServerToolSpec[]
  clientTools: ToolDef[]
  /** The tool executor for one lane; `onProgress` patches that lane's own steps. */
  makeExecutor: (laneId: string, onProgress: (useId: string, patch: CopilotToolProgress) => void) => ToolExecutor
  /** Every crew operation, in order (record onto the run_agents step / stream it). */
  onOp: (op: CopilotCrewOp) => void
  /** The whole run's signal (Stop, detach, timeout). */
  signal?: AbortSignal
  /** The user's per-lane Stop. */
  laneSignal?: (laneId: string) => AbortSignal | undefined
  /** Opens a lane's credit hold before its loop starts; a throw fails that lane only.
   *  Absent on the user's own key. */
  openGate?: (laneId: string, messages: MessageParam[]) => Promise<CrewLaneGate>
  /** Output cap per lane request. */
  maxTokens: number
  maxRounds?: number
  /** Resume: the crew as checkpointed and each lane's own state. */
  resume?: { crew: CopilotCrew, lanes: Record<string, CrewLaneCheckpoint> }
  /** A lane's state changed in a way a resume must know (a round, the end). */
  onLaneCheckpoint?: (laneId: string, state: CrewLaneCheckpoint) => void
  /** Credits a usage costs on this transport (platform), for the board. */
  creditsFor?: (usage: TokenUsage) => number | undefined
  now?: () => number
}

/** The lane's last answer text: the prose after its final tool round. */
function reportOf(text: string, status: CrewLaneStatus, error?: string): string {
  const body = text.trim()
  if (status === 'stopped') return body ? `${body}\n\n(Stopped by the user before it finished.)` : 'Stopped by the user before it finished.'
  if (status === 'failed') return `This agent failed: ${error ?? 'unknown error'}.${body ? `\nWhat it had so far:\n${body}` : ''}`
  return body || 'The agent finished without writing a report.'
}

function subtractUsage(a: TokenUsage, b: TokenUsage): TokenUsage {
  return {
    inputTokens: Math.max(0, a.inputTokens - b.inputTokens),
    outputTokens: Math.max(0, a.outputTokens - b.outputTokens),
    cacheReadTokens: Math.max(0, a.cacheReadTokens - b.cacheReadTokens),
    cacheWriteTokens: Math.max(0, a.cacheWriteTokens - b.cacheWriteTokens)
  }
}

function capReport(text: string): string {
  return text.length > CREW_REPORT_MAX_CHARS ? `${text.slice(0, CREW_REPORT_MAX_CHARS)}… (report truncated)` : text
}

function errorText(err: unknown): string {
  const status = (err as { statusCode?: number, status?: number })?.statusCode ?? (err as { status?: number })?.status
  if (status === 402) return 'not enough credits for this agent'
  if (status === 429) return 'the AI provider is rate-limiting requests'
  return err instanceof Error ? err.message : String(err)
}

/** Text-tracking for a lane's report: prose since its last tool call. */
function trackReport(): { onEvent: (ev: LoopEvent) => void, text: () => string } {
  let current = ''
  return {
    onEvent: (ev) => {
      if (ev.kind === 'tool-run' || ev.kind === 'search-start') current = ''
      else if (ev.kind === 'text-delta') current += ev.delta
      else if (ev.kind === 'text-stop') current += '\n'
    },
    text: () => current
  }
}

/**
 * Run the crew a run_agents call asked for and return the director's tool result.
 * Never throws for a lane's failure — each lane fails alone. A run-level abort (Stop,
 * detach) leaves unfinished lanes as they are, so a resume can continue them.
 */
export async function runCopilotCrew(opts: RunCopilotCrewOptions): Promise<ToolResult> {
  const now = opts.now ?? Date.now
  const parsed = parseCrewInput(opts.input)
  if (parsed.error && !opts.resume) return { content: parsed.error, isError: true }

  // ── The crew as it starts (or as the checkpoint left it) ────────────────
  const resumed = opts.resume
  const crew: CopilotCrew = resumed
    ? structuredClone(resumed.crew)
    : {
        title: parsed.title,
        startedAt: now(),
        lanes: parsed.agents.map((a, i): CopilotCrewLane => ({
          id: makeLaneId(opts.toolUseId, i),
          index: i,
          title: a.title,
          task: a.task,
          status: 'waiting',
          model: opts.model,
          rounds: 0,
          toolCount: 0,
          events: []
        }))
      }
  if (resumed) {
    // Lanes the dead attempt left running continue from their own transcript.
    for (const lane of crew.lanes) {
      if (!isLaneSettled(lane.status)) lane.status = 'waiting'
    }
  }
  opts.onOp({ op: 'start', crew: structuredClone(crew) })

  const count = crew.lanes.length
  const stagger = createStaggerGate()
  const firstToRun = crew.lanes.find((l) => !isLaneSettled(l.status))
  if (!firstToRun) stagger.release()

  const meta = (lane: CopilotCrewLane, patch: Partial<Omit<CopilotCrewLane, 'id' | 'events'>>) => {
    Object.assign(lane, patch)
    opts.onOp({ op: 'meta', lane: lane.id, meta: patch })
  }

  const runLane = async (lane: CopilotCrewLane): Promise<void> => {
    if (isLaneSettled(lane.status)) return
    const checkpoint = resumed?.lanes[lane.id]
    const isFirst = lane === firstToRun
    const stopSignal = opts.laneSignal?.(lane.id)
    let gate: CrewLaneGate | null = null
    let usage: TokenUsage = checkpoint?.usage ?? lane.usage ?? zeroUsage()
    const usageAtOpen = usage
    let rounds = checkpoint?.rounds ?? lane.rounds ?? 0
    let outChars = 0
    let transcript: MessageParam[] = checkpoint?.transcript?.length
      ? checkpoint.transcript
      : [{ role: 'user', content: crewLaneBrief(lane.index, count, lane.title, lane.task) }]
    const report = trackReport()
    const ac = new AbortController()
    const abort = () => ac.abort()
    opts.signal?.addEventListener('abort', abort, { once: true })
    stopSignal?.addEventListener('abort', abort, { once: true })

    let status: CrewLaneStatus = 'done'
    let error: string | undefined
    try {
      if (!isFirst) await stagger.ready
      if (opts.signal?.aborted) return
      if (stopSignal?.aborted) {
        status = 'stopped'
        return
      }
      if (opts.openGate) gate = await opts.openGate(lane.id, transcript)
      meta(lane, { status: 'working', startedAt: lane.startedAt ?? now(), model: opts.model })

      const executeTool = opts.makeExecutor(lane.id, (useId, patch) => opts.onOp({ op: 'progress', lane: lane.id, useId, patch }))
      await runCopilotAgentLoop({
        client: opts.client,
        model: opts.model,
        maxTokens: Math.min(opts.maxTokens, gate?.maxTokens ?? opts.maxTokens),
        thinking: opts.tuning.thinking,
        outputConfig: opts.tuning.outputConfig,
        system: opts.system,
        messages: transcript,
        serverTools: opts.serverTools,
        clientTools: opts.clientTools,
        executeTool,
        onEvent: (ev) => {
          report.onEvent(ev)
          if (ev.kind === 'text-delta') outChars += ev.delta.length
          opts.onOp({ op: 'event', lane: lane.id, ev })
        },
        onFirstByte: () => {
          if (isFirst) stagger.release()
          if (!lane.firstByteAt) meta(lane, { firstByteAt: now() })
        },
        onUsage: (u) => {
          usage = addUsage(usage, u)
          rounds++
          meta(lane, { usage, rounds, ...(opts.creditsFor ? { credits: opts.creditsFor(usage) } : {}) })
        },
        onRound: (msgs) => {
          transcript = msgs
          opts.onLaneCheckpoint?.(lane.id, { status: 'working', transcript: msgs, rounds, usage })
        },
        maxRounds: Math.max(1, (opts.maxRounds ?? CREW_LANE_MAX_ROUNDS) - (checkpoint?.rounds ?? 0)),
        signal: ac.signal
      })
    } catch (err) {
      if (opts.signal?.aborted) return // run-level: leave the lane resumable
      if (stopSignal?.aborted) status = 'stopped'
      else {
        status = 'failed'
        error = errorText(err)
      }
    } finally {
      if (isFirst) stagger.release()
      opts.signal?.removeEventListener('abort', abort)
      stopSignal?.removeEventListener('abort', abort)
      // The hold pays only for what THIS attempt spent: a resumed lane's earlier usage was
      // settled by the attempt that spent it.
      const credits = gate ? await gate.finish(subtractUsage(usage, usageAtOpen), outChars).catch(() => undefined) : undefined
      // A run-level abort leaves the lane as it was, for the resume to continue.
      if (!opts.signal?.aborted) {
        const text = capReport(reportOf(report.text(), status, error))
        const spent = opts.creditsFor?.(usage)
        meta(lane, {
          status,
          endedAt: now(),
          report: text,
          usage,
          rounds,
          ...(error ? { error } : {}),
          ...(spent !== undefined ? { credits: spent } : credits !== undefined ? { credits } : {})
        })
        opts.onLaneCheckpoint?.(lane.id, { status, report: text, rounds, usage })
      }
    }
  }

  try {
    await Promise.all(crew.lanes.map((lane) => runLane(lane)))
  } finally {
    stagger.dispose()
  }
  if (opts.signal?.aborted) {
    // The run is going down (Stop / detach / timeout): the director's loop throws next.
    return { content: 'The crew was interrupted.', isError: true }
  }

  const endedAt = now()
  crew.endedAt = endedAt
  opts.onOp({ op: 'end', endedAt })

  const failed = crew.lanes.filter((l) => l.status === 'failed').length
  const body = crew.lanes
    .map((l) => `## Agent ${l.index + 1} — ${l.title} (${l.status})\n${l.report ?? reportOf('', l.status, l.error)}`)
    .join('\n\n')
  const head = failed === crew.lanes.length
    ? 'Every agent failed. Do the work yourself, or tell the user what blocked it.'
    : failed
      ? `${failed} of ${crew.lanes.length} agents failed — finish their parts yourself if they matter.`
      : `All ${crew.lanes.length} agents finished.`
  return {
    content: `${head}\n\n${body}`,
    isError: failed === crew.lanes.length,
    meta: {
      lanes: crew.lanes.map((l) => ({ id: l.id, title: l.title, status: l.status, widgets: l.widgets ?? [] }))
    }
  }
}
