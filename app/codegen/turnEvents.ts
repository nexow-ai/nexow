// The ordered TIMELINE of one assistant turn in the widget builder — what the model
// said, thought, called and delegated, in the order it happened — and the one reducer
// that builds it from the stream callbacks.
//
// Why a timeline: the chat used to keep the last round's prose plus a flat list of
// "actions", so it could not show that a probe came before a write, that a repair
// round rewrote a file, or what a tool returned. The transcript now renders these
// events the way a CLI prints them (prose row, tool row with its result, task card
// for a subagent, a todo checklist updated in place).
//
// ONE recorder for every executor. The browser feeds it from useAnthropicStream's
// callbacks (platform records or the in-browser loop alike); the widgets:build sweep
// feeds it from the loop's callbacks directly, so a turn rescued server-side carries
// the same transcript a connected tab would have recorded. Mirrors
// app/copilot/copilotEvents.ts: mutation is IN PLACE so a Vue-reactive array paints
// per delta without a whole-array reassignment.
//
// DOM-free and SDK-free (shared by app/, server/ and tests).

import type { TokenUsage } from './usage'
import { addUsage, zeroUsage } from './usage'
import type { WidgetChatAction } from '~/widgets/db'
import { probeHostLabel } from './probe'
import { toolInputLabel, venueFromDocPath } from './activity'
import type { PlotSpec } from './replTool'

export type WidgetTodoStatus = 'pending' | 'in_progress' | 'done'
export interface WidgetTodoItem {
  text: string
  status: WidgetTodoStatus
}

export type WidgetAgentRole = 'research' | 'review' | 'verifier'
export type WidgetAgentStatus = 'working' | 'done' | 'failed'
export type WidgetToolStatus = 'running' | 'done' | 'error'

export interface WidgetSearchHit {
  title: string
  url: string
}

/** Structured facts about a tool result the row can summarise without parsing prose:
 *  line counts for reads/writes, the diff stat of an edit, the HTTP status of a probe. */
export interface WidgetToolMeta {
  lines?: number
  added?: number
  removed?: number
  line?: number
  replacements?: number
  status?: number
  json?: boolean
  bytes?: number
  results?: WidgetSearchHit[]
}

export type WidgetTurnEvent =
  | { id: string; type: 'text'; text: string; done?: boolean }
  /** `ms`: first delta to latest — the block's own reasoning time, not the turn's. */
  | { id: string; type: 'thinking'; text: string; done?: boolean; agent?: string; ms?: number }
  | {
      id: string
      type: 'tool'
      name: string
      input?: Record<string, unknown>
      status: WidgetToolStatus
      result?: string
      meta?: WidgetToolMeta
      ms?: number
      /** The lane this call ran in — a subagent's tool_use id or 'verifier'. Absent = the builder. */
      agent?: string
    }
  | {
      id: string
      type: 'agent'
      role: WidgetAgentRole
      title?: string
      status: WidgetAgentStatus
      count?: number
      issues?: number
      tokens?: number
      ms?: number
      summary?: string
    }
  | { id: string; type: 'todo'; items: WidgetTodoItem[] }
  /** A chart the agent drew inline (plot_data, or a `{ plot }` returned by run_js). */
  | { id: string; type: 'plot'; spec: PlotSpec }
  | { id: string; type: 'usage'; round: number; agent?: string; usage: TokenUsage }
  | { id: string; type: 'interrupted' }
  | { id: string; type: 'error'; code?: string; message: string }

/** Size caps — a message is one replicated doc, so a turn's transcript must stay small
 *  whatever the model did. Applied by capTurnEvents in this order; rows are never dropped. */
export const TURN_EVENT_CAPS = {
  /** Each string field of a tool input (edit_file's old/new snippets are the big ones). */
  toolInputString: 2_000,
  /** The result text kept on a tool row (the model saw the whole thing; the row shows a summary). */
  toolResult: 600,
  agentSummary: 1_500,
  agentTitle: 80,
  todoItems: 30,
  todoText: 200,
  thinkingBlock: 20_000,
  eventsPerMessage: 400,
  /** JSON size of the whole array on one message. */
  messageJson: 48_000,
  /** Where trimming shrinks tool input strings to when the message is still too big. */
  trimmedInputString: 200,
  trimmedThinkingBlock: 2_000
} as const

/** What an executor may hand back for a tool call instead of a bare string: the
 *  result text the model reads, whether the call succeeded, and structured meta for
 *  the transcript row (a draft's lastChange, a probe's status). */
export interface ToolExecution {
  content: string
  ok?: boolean
  meta?: WidgetToolMeta
}

/** The lane a tool call runs in, passed to executors so a subagent's reads are scoped. */
export interface ToolCallContext {
  agent?: string
  /** The Anthropic tool_use id of the call — what a browser-executed tool is keyed by. */
  toolUseId?: string
}

export const WRITE_TOOLS = ['write_file', 'edit_file', 'delete_file', 'move_file', 'write_widget'] as const

export function isWriteTool(name: string): boolean {
  return (WRITE_TOOLS as readonly string[]).includes(name)
}

let counter = 0
function uid(): string {
  counter = (counter + 1) % 1_000_000
  return `${Date.now().toString(36)}-${counter.toString(36)}-${Math.random().toString(36).slice(2, 7)}`
}

function cap(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n)}…` : s
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined
}

/**
 * The part of a tool's input worth carrying on the row: paths, URLs, queries and the
 * snippets an edit swapped — never a whole file (write_file's `content` is the module
 * itself; the committed version holds it). Strings are capped per TURN_EVENT_CAPS.
 */
export function boundToolInput(name: string, input: Record<string, unknown> | undefined): Record<string, unknown> {
  const i = input ?? {}
  const max: number = TURN_EVENT_CAPS.toolInputString
  const out: Record<string, unknown> = {}
  const take = (key: string, limit = max) => {
    const v = i[key]
    if (typeof v === 'string') out[key] = cap(v, limit)
    else if (typeof v === 'number' || typeof v === 'boolean') out[key] = v
  }
  switch (name) {
    case 'edit_file':
      take('path'); take('old_string'); take('new_string'); take('replace_all')
      break
    case 'write_file':
      take('path')
      break
    case 'write_widget':
      out.path = 'index.js'
      break
    case 'read_file':
      take('path'); take('offset'); take('limit')
      break
    case 'list_files':
    case 'delete_file':
    case 'get_venue_doc':
      take('path')
      break
    case 'move_file':
      take('from'); take('to')
      break
    case 'probe_url':
      take('url'); take('method')
      break
    case 'search_public_apis':
    case 'web_search':
      take('query')
      break
    case 'run_agent':
      take('role'); take('task', 500)
      break
    case 'set_todos':
    case 'write_api_spec':
      break
    default:
      for (const key of Object.keys(i)) take(key, TURN_EVENT_CAPS.trimmedInputString)
  }
  // An older server's records carry the human label in `path` whatever the tool was
  // (see toolInputLabel) — keep it so the row still has something to show and to pair on.
  if (!Object.keys(out).length && typeof i.path === 'string') out.path = cap(i.path, max)
  return out
}

/** What a tool's result string says in numbers, for rows whose executor handed back no
 *  structured meta (an older server, the verifier's probes, BYOK fallbacks). */
export function toolMetaFromResult(name: string, result: string | undefined): WidgetToolMeta | undefined {
  if (!result) return undefined
  const meta: WidgetToolMeta = {}
  if (name === 'probe_url') {
    const m = /^HTTP (\d{3})(?: \((JSON|non-JSON)[^)]*\))?/.exec(result)
    if (m) {
      meta.status = Number(m[1])
      if (m[2]) meta.json = m[2] === 'JSON'
      const nl = result.indexOf('\n')
      if (nl >= 0) meta.bytes = result.length - nl - 1
    }
  } else if (name === 'read_file') {
    const m = /\((\d+) lines\)/.exec(result)
    if (m) meta.lines = Number(m[1])
  } else if (name === 'write_file' || name === 'write_widget') {
    const m = /\((\d+) lines,/.exec(result)
    if (m) meta.lines = Number(m[1])
  } else if (name === 'edit_file') {
    const one = /1 replacement at line (\d+)\./.exec(result)
    const many = /(\d+) replacements\./.exec(result)
    if (one) { meta.replacements = 1; meta.line = Number(one[1]) }
    else if (many) meta.replacements = Number(many[1])
    const lines = /now (\d+) lines/.exec(result)
    if (lines) meta.lines = Number(lines[1])
  } else if (name === 'list_files') {
    const m = /^(\d+) files/.exec(result)
    if (m) meta.lines = Number(m[1])
  } else if (name === 'search_public_apis') {
    const m = /^(\d+) keyless/.exec(result)
    meta.lines = m ? Number(m[1]) : 0
  }
  return Object.keys(meta).length ? meta : undefined
}

/**
 * The legacy flat action list, derived from the timeline — so publish/remix/library
 * readers that never learned about events keep seeing exactly what they saw before:
 * one chip per doc read / probe / directory search / web search, and ONE 'writing'
 * chip per turn that changed a file.
 */
export function actionsFromEvents(events: readonly WidgetTurnEvent[]): WidgetChatAction[] {
  const out: WidgetChatAction[] = []
  let wrote = false
  for (const ev of events) {
    if (ev.type !== 'tool') continue
    const done = ev.status !== 'running'
    const label = toolInputLabel(ev.input)
    switch (ev.name) {
      case 'get_venue_doc':
        out.push({ kind: 'connector', detail: venueFromDocPath(label).toUpperCase() || label, done })
        break
      case 'probe_url':
        out.push({ kind: 'probe', detail: probeHostLabel(label), done })
        break
      case 'search_public_apis':
        out.push({ kind: 'api-search', detail: label, done })
        break
      case 'web_search':
        out.push({ kind: 'web-search', detail: label || undefined, done, ...(done ? { results: ev.meta?.results ?? [] } : {}) })
        break
      default:
        if (!wrote && isWriteTool(ev.name) && ev.status === 'done') {
          wrote = true
          out.push({ kind: 'writing', done: true })
        }
    }
  }
  return out
}

/** Total spend recorded on a timeline (every round, children included). */
export function sumTurnUsage(events: readonly WidgetTurnEvent[]): TokenUsage {
  let total = zeroUsage()
  for (const ev of events) if (ev.type === 'usage') total = addUsage(total, ev.usage)
  return total
}

/**
 * Enforce TURN_EVENT_CAPS on a settled timeline. Per-event caps first; then, while the
 * JSON is still over `messageJson`, trim in order of how little the row loses: tool
 * results (oldest first), tool input strings, thinking text. Never drops a row — the
 * transcript must stay a complete account of the turn. Returns a NEW array.
 */
export function capTurnEvents(events: readonly WidgetTurnEvent[]): WidgetTurnEvent[] {
  const C = TURN_EVENT_CAPS
  const out: WidgetTurnEvent[] = events.slice(-C.eventsPerMessage).map((ev) => {
    switch (ev.type) {
      case 'tool': {
        const next = { ...ev }
        if (next.input) {
          const input: Record<string, unknown> = {}
          for (const [k, v] of Object.entries(next.input)) input[k] = typeof v === 'string' ? cap(v, C.toolInputString) : v
          next.input = input
        }
        if (next.result) next.result = cap(next.result, C.toolResult)
        return next
      }
      case 'agent':
        return {
          ...ev,
          ...(ev.title ? { title: cap(ev.title, C.agentTitle) } : {}),
          ...(ev.summary ? { summary: cap(ev.summary, C.agentSummary) } : {})
        }
      case 'todo':
        return { ...ev, items: ev.items.slice(0, C.todoItems).map((it) => ({ text: cap(it.text, C.todoText), status: it.status })) }
      case 'thinking':
        return { ...ev, text: cap(ev.text, C.thinkingBlock) }
      default:
        return { ...ev }
    }
  })
  const size = () => JSON.stringify(out).length
  if (size() <= C.messageJson) return out
  for (const ev of out) {
    if (ev.type === 'tool' && ev.result) {
      delete ev.result
      if (size() <= C.messageJson) return out
    }
  }
  for (const ev of out) {
    if (ev.type === 'tool' && ev.input) {
      const input: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(ev.input)) input[k] = typeof v === 'string' ? cap(v, C.trimmedInputString) : v
      ev.input = input
      if (size() <= C.messageJson) return out
    }
  }
  for (const ev of out) {
    if (ev.type === 'thinking') {
      ev.text = cap(ev.text, C.trimmedThinkingBlock)
      if (size() <= C.messageJson) return out
    }
  }
  return out
}

// ───────────────────────────── the recorder ──────────────────────────────

export interface TurnToolStart {
  /** The Anthropic tool_use id. Absent on an older server's records and on the verifier's probes. */
  id?: string
  name: string
  input?: Record<string, unknown>
  agent?: string
}

export interface TurnToolEnd extends TurnToolStart {
  ok?: boolean
  result?: string
  meta?: WidgetToolMeta
  ms?: number
}

export interface TurnAgentUpdate {
  id: string
  state: WidgetAgentStatus
  role?: WidgetAgentRole
  title?: string
  count?: number
  issues?: number
  tokens?: number
  ms?: number
  summary?: string
}

export interface TurnRecorder {
  /** A thinking delta. Opens a thinking block when none is open for that lane; the loop's
   *  '\n\n' separator between rounds never opens an empty block. */
  thinking: (delta: string, agent?: string) => void
  /** A prose delta of the builder. Opens a text block LAZILY; closes an open thinking block. */
  text: (delta: string) => void
  /** TURN_RESET ('\f'): the open text block is finished. Never opens one — the loop sends
   *  the boundary eagerly before every main round, tools-only rounds included. */
  textBoundary: () => void
  /** A file's content began streaming (the builder's eager tool input). Opens its write
   *  row now, which the tool start then adopts: the loop reports a call only once its
   *  input is complete, which for a write is after the whole file has streamed. */
  writeStream: (path: string) => void
  toolStart: (e: TurnToolStart) => void
  toolEnd: (e: TurnToolEnd) => void
  searchStart: (e: { id: string; query?: string; agent?: string }) => void
  searchEnd: (e: { id: string; results?: WidgetSearchHit[]; error?: string; agent?: string }) => void
  /** A lane changed state (the verifier, a subagent). Upserts by id. */
  agent: (e: TurnAgentUpdate) => void
  /** The model replaced its todo list — ONE row per turn, updated in place. */
  todo: (items: WidgetTodoItem[]) => void
  /** The model drew a chart inline. */
  plot: (spec: PlotSpec) => void
  usage: (u: TokenUsage, info?: { round?: number; agent?: string }) => void
  interrupted: () => void
  error: (code: string | undefined, message: string) => void
  /** The live array (the one handed in, or the recorder's own). */
  events: () => WidgetTurnEvent[]
  /** Close every open block and running row, apply the caps, return a plain copy. */
  settle: (opts?: { stopped?: boolean }) => WidgetTurnEvent[]
  /** The last text block's prose — what the loop returns and `content` stores. */
  lastText: () => string
  actions: () => WidgetChatAction[]
}

/**
 * Build a recorder over `getEvents()` — the array to append to / mutate in place. A
 * getter, so the browser resolves the live message's reactive array on every event;
 * with no getter the recorder keeps its own array (the sweep, tests).
 */
export function createTurnRecorder(opts: { getEvents?: () => WidgetTurnEvent[] | undefined; now?: () => number } = {}): TurnRecorder {
  const own: WidgetTurnEvent[] = []
  const now = opts.now ?? (() => Date.now())
  const events = (): WidgetTurnEvent[] => opts.getEvents?.() ?? own
  // tool_use id / agent id → event id, plus when each tool row (for `ms` when the
  // executor reports none) and each open reasoning block started.
  const byKey = new Map<string, string>()
  const startedAt = new Map<string, number>()
  let openText: string | null = null
  const openThinking = new Map<string, string>() // lane ('' = builder) → event id
  let todoId: string | null = null

  const find = (eventId: string | undefined | null): WidgetTurnEvent | undefined =>
    eventId ? events().find((e) => e.id === eventId) : undefined
  const push = (ev: WidgetTurnEvent): WidgetTurnEvent => {
    events().push(ev)
    // Read back through the array: a reactive array hands out a proxy, and later
    // mutations must go through that proxy to paint.
    return events()[events().length - 1]!
  }
  const closeText = () => {
    const e = find(openText)
    if (e?.type === 'text') e.done = true
    openText = null
  }
  const closeThinking = (lane: string) => {
    const e = find(openThinking.get(lane))
    if (e?.type === 'thinking') {
      e.done = true
      startedAt.delete(e.id)
    }
    openThinking.delete(lane)
  }

  const thinking = (delta: string, agent?: string) => {
    const lane = agent ?? ''
    const open = find(openThinking.get(lane))
    if (open?.type === 'thinking') {
      open.text += delta
      // Timed to the latest delta, not to the close: a block closes when the next tool
      // STARTS, which for a write_file is after its whole input has streamed.
      const began = startedAt.get(open.id)
      if (began !== undefined) open.ms = now() - began
      return
    }
    const first = delta.replace(/^\s+/, '')
    if (!first) return
    if (!agent) closeText()
    const ev = push({ id: uid(), type: 'thinking', text: first, done: false, ms: 0, ...(agent ? { agent } : {}) })
    openThinking.set(lane, ev.id)
    startedAt.set(ev.id, now())
  }

  const text = (delta: string) => {
    const open = find(openText)
    if (open?.type === 'text') {
      open.text += delta
      return
    }
    if (!delta) return
    closeThinking('')
    const ev = push({ id: uid(), type: 'text', text: delta, done: false })
    openText = ev.id
  }

  const textBoundary = () => closeText()

  const toolKey = (e: TurnToolStart) => (e.id ? `tool:${e.id}` : null)

  // path → the write row opened while that file streams, until its tool start adopts it.
  // '' is the single-file write_widget, which streams without a path.
  const streaming = new Map<string, string>()
  const streamName = (path: string) => (path ? 'write_file' : 'write_widget')

  const writeStream = (path: string) => {
    if (streaming.has(path)) return
    closeText()
    closeThinking('')
    const ev = push({ id: uid(), type: 'tool', name: streamName(path), input: path ? { path } : {}, status: 'running' })
    streaming.set(path, ev.id)
    startedAt.set(ev.id, now())
  }

  const toolStart = (e: TurnToolStart) => {
    if (!e.agent && (e.name === 'write_file' || e.name === 'write_widget')) {
      const path = typeof e.input?.path === 'string' ? e.input.path : ''
      const open = find(streaming.get(path))
      streaming.delete(path)
      if (open?.type === 'tool' && open.name === e.name) {
        open.input = boundToolInput(e.name, e.input)
        const key = toolKey(e)
        if (key) byKey.set(key, open.id)
        return
      }
    }
    // A builder tool call means its text/thinking blocks are over; a lane's (verifier,
    // subagent) runs concurrently with the builder's prose and must not split it.
    if (!e.agent) {
      closeText()
      closeThinking('')
    }
    const ev = push({
      id: uid(),
      type: 'tool',
      name: e.name,
      input: boundToolInput(e.name, e.input),
      status: 'running',
      ...(e.agent ? { agent: e.agent } : {})
    })
    const key = toolKey(e)
    if (key) byKey.set(key, ev.id)
    startedAt.set(ev.id, now())
  }

  const findRunning = (e: TurnToolStart): WidgetTurnEvent | undefined => {
    const key = toolKey(e)
    const byId = key ? find(byKey.get(key)) : undefined
    if (byId?.type === 'tool') return byId
    // No id (older server / verifier probe): the oldest running row of the same tool,
    // same label and same lane — the pairing the activity chips used.
    const label = toolInputLabel(e.input)
    return events().find(
      (x) => x.type === 'tool' && x.status === 'running' && x.name === e.name && (x.agent ?? '') === (e.agent ?? '') && toolInputLabel(x.input) === label
    )
  }

  const toolEnd = (e: TurnToolEnd) => {
    let ev = findRunning(e)
    if (!ev) {
      // An end with no start (a dropped record): still a row, so the transcript is complete.
      ev = push({ id: uid(), type: 'tool', name: e.name, input: boundToolInput(e.name, e.input), status: 'running', ...(e.agent ? { agent: e.agent } : {}) })
    }
    if (ev.type !== 'tool') return
    ev.status = e.ok === false ? 'error' : 'done'
    if (e.result) ev.result = cap(e.result, TURN_EVENT_CAPS.toolResult)
    const meta = e.meta ?? toolMetaFromResult(e.name, e.result)
    if (meta) ev.meta = { ...(ev.meta ?? {}), ...meta }
    const began = startedAt.get(ev.id)
    const ms = typeof e.ms === 'number' ? e.ms : began !== undefined ? now() - began : undefined
    if (ms !== undefined) ev.ms = Math.max(0, ms)
    startedAt.delete(ev.id)
  }

  const searchStart = (e: { id: string; query?: string; agent?: string }) => {
    toolStart({ id: `search:${e.id}`, name: 'web_search', input: { query: e.query ?? '' }, agent: e.agent })
  }
  const searchEnd = (e: { id: string; results?: WidgetSearchHit[]; error?: string; agent?: string }) => {
    const key = `tool:search:${e.id}`
    let ev = find(byKey.get(key))
    if (ev?.type !== 'tool') {
      ev = events().find((x) => x.type === 'tool' && x.name === 'web_search' && x.status === 'running' && (x.agent ?? '') === (e.agent ?? ''))
    }
    if (!ev) ev = push({ id: uid(), type: 'tool', name: 'web_search', input: {}, status: 'running', ...(e.agent ? { agent: e.agent } : {}) })
    if (ev.type !== 'tool') return
    ev.status = e.error ? 'error' : 'done'
    if (e.error) ev.result = cap(e.error, TURN_EVENT_CAPS.toolResult)
    ev.meta = { ...(ev.meta ?? {}), results: e.results ?? [] }
    const began = startedAt.get(ev.id)
    if (began !== undefined) ev.ms = Math.max(0, now() - began)
    startedAt.delete(ev.id)
  }

  const agent = (e: TurnAgentUpdate) => {
    const key = `agent:${e.id}`
    const role: WidgetAgentRole = e.role ?? (e.id === 'verifier' ? 'verifier' : 'research')
    let ev = find(byKey.get(key))
    if (ev?.type !== 'agent') {
      // The event id IS the lane key: tool rows carry `agent: <lane>` and the transcript
      // nests them under `agent:<lane>` with no second lookup.
      ev = push({ id: key, type: 'agent', role, status: e.state, ...(e.title ? { title: cap(e.title, TURN_EVENT_CAPS.agentTitle) } : {}) })
      byKey.set(key, ev.id)
      startedAt.set(ev.id, now())
    }
    if (ev.type !== 'agent') return
    ev.status = e.state
    if (e.role) ev.role = e.role
    if (e.title && !ev.title) ev.title = cap(e.title, TURN_EVENT_CAPS.agentTitle)
    if (typeof e.count === 'number') ev.count = e.count
    if (typeof e.issues === 'number') ev.issues = e.issues
    if (typeof e.tokens === 'number') ev.tokens = e.tokens
    if (typeof e.summary === 'string' && e.summary) ev.summary = cap(e.summary, TURN_EVENT_CAPS.agentSummary)
    if (e.state !== 'working') {
      const began = startedAt.get(ev.id)
      const ms = typeof e.ms === 'number' ? e.ms : began !== undefined ? now() - began : undefined
      if (ms !== undefined) ev.ms = Math.max(0, ms)
      startedAt.delete(ev.id)
    }
  }

  const todo = (items: WidgetTodoItem[]) => {
    const clean = items
      .slice(0, TURN_EVENT_CAPS.todoItems)
      .map((it) => ({ text: cap(String(it.text ?? '').trim(), TURN_EVENT_CAPS.todoText), status: it.status }))
      .filter((it) => it.text)
    const ev = find(todoId)
    if (ev?.type === 'todo') {
      ev.items = clean
      return
    }
    todoId = push({ id: uid(), type: 'todo', items: clean }).id
  }

  const plot = (spec: PlotSpec) => {
    push({ id: uid(), type: 'plot', spec })
  }

  const usage = (u: TokenUsage, info?: { round?: number; agent?: string }) => {
    push({ id: uid(), type: 'usage', round: info?.round ?? 0, ...(info?.agent ? { agent: info.agent } : {}), usage: { ...u } })
  }

  const interrupted = () => { push({ id: uid(), type: 'interrupted' }) }
  const error = (code: string | undefined, message: string) => {
    push({ id: uid(), type: 'error', ...(code ? { code } : {}), message: cap(message, 500) })
  }

  const settle = (o?: { stopped?: boolean }) => {
    closeText()
    for (const lane of Array.from(openThinking.keys())) closeThinking(lane)
    for (const ev of events()) {
      if (ev.type === 'tool' && ev.status === 'running') ev.status = 'error'
      if (ev.type === 'agent' && ev.status === 'working') ev.status = 'failed'
    }
    if (o?.stopped) interrupted()
    return capTurnEvents(JSON.parse(JSON.stringify(events())) as WidgetTurnEvent[])
  }

  const lastText = () => {
    const list = events()
    for (let i = list.length - 1; i >= 0; i--) {
      const ev = list[i]!
      if (ev.type === 'text') return ev.text
    }
    return ''
  }

  return {
    thinking,
    text,
    textBoundary,
    toolStart,
    toolEnd,
    searchStart,
    searchEnd,
    agent,
    todo,
    plot,
    usage,
    interrupted,
    error,
    events,
    settle,
    lastText,
    writeStream,
    actions: () => actionsFromEvents(events())
  }
}
