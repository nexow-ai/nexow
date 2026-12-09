// How the transcript reads a chat message: which timeline to show (the live one while a
// turn streams, the stored one after, a synthesized one for turns recorded before
// timelines existed), how rows nest under a subagent's card, and the one-line labels a
// tool row prints. Pure, so the Vue components stay thin and the rules are testable.

import type { WidgetChatMessage } from '~/widgets/db'
import type { TokenUsage } from '~/codegen/usage'
import { sumTurnUsage, type WidgetTurnEvent } from '~/codegen/turnEvents'
import { toolInputLabel } from '~/codegen/activity'
import { parseAssistantOptions } from '~/codegen/widgetChatHelpers'

/** The timeline to render for a message: live events for the streaming turn, stored
 *  events for a settled one, or a synthesis from the legacy fields. */
export function timelineFor(m: WidgetChatMessage, live?: readonly WidgetTurnEvent[] | null): WidgetTurnEvent[] {
  if (m.pending && live) return live as WidgetTurnEvent[]
  if (m.events?.length) return m.options?.length ? withoutOptionsLine(m.events) : m.events
  return legacyEvents(m)
}

/** The reply's closing "Options: A · B" line renders as the quick-reply buttons, so the
 *  prose row drops it, as `content` already does. */
function withoutOptionsLine(events: WidgetTurnEvent[]): WidgetTurnEvent[] {
  for (let i = events.length - 1; i >= 0; i--) {
    const ev = events[i]!
    if (ev.type !== 'text') continue
    const { content, options } = parseAssistantOptions(ev.text)
    if (!options.length) return events
    const out = events.slice()
    if (content.trim()) out[i] = { ...ev, text: content }
    else out.splice(i, 1)
    return out
  }
  return events
}

/** A timeline for a message recorded before events existed, from `actions`,
 *  `thinking` and `content` — so an old thread still renders as rows. */
export function legacyEvents(m: WidgetChatMessage): WidgetTurnEvent[] {
  const out: WidgetTurnEvent[] = []
  let n = 0
  const id = () => `${m.id}-legacy-${n++}`
  if (m.thinking?.trim()) out.push({ id: id(), type: 'thinking', text: m.thinking, done: true })
  for (const a of m.actions ?? []) {
    const status = a.done === false ? 'running' : 'done'
    switch (a.kind) {
      case 'connector':
        out.push({ id: id(), type: 'tool', name: 'get_venue_doc', input: { path: a.detail ?? '' }, status })
        break
      case 'web-search':
        out.push({ id: id(), type: 'tool', name: 'web_search', input: { query: a.detail ?? '' }, status, ...(a.results ? { meta: { results: a.results } } : {}) })
        break
      case 'api-search':
        out.push({ id: id(), type: 'tool', name: 'search_public_apis', input: { query: a.detail ?? '' }, status })
        break
      case 'probe':
        out.push({ id: id(), type: 'tool', name: 'probe_url', input: { url: a.detail ?? '' }, status })
        break
      case 'writing':
        out.push({ id: id(), type: 'tool', name: 'write_file', input: { path: 'index.js' }, status: 'done' })
        break
      default:
        break
    }
  }
  if (m.content?.trim()) out.push({ id: id(), type: 'text', text: m.content, done: !m.pending })
  return out
}

export type TaskItem = {
  kind: 'task'
  agent: Extract<WidgetTurnEvent, { type: 'agent' }>
  /** The lane's tool rows (kept for counts and older callers). */
  tools: Extract<WidgetTurnEvent, { type: 'tool' }>[]
  /** The lane's whole log in order — its reasoning, its prose and its tool rows. */
  rows: WidgetTurnEvent[]
}

export type TranscriptItem =
  | { kind: 'event'; event: WidgetTurnEvent }
  | TaskItem
  /** Agents that ran IN PARALLEL: one board, one row each. `plan` when a planning step
   *  chose the team, in which case its agents are on the board before they start. */
  | TeamItem

export interface TeamItem {
  kind: 'team'
  id: string
  tasks: TaskItem[]
  plan?: Extract<WidgetTurnEvent, { type: 'plan' }>
}

/**
 * Rows in display order: a subagent's rows — tool calls, reasoning, prose — nest under
 * that agent's card (`agent:<lane>` — the recorder's deterministic id); the builder's
 * run_agent call folds into the card it spawned; usage rows are not rows; everything
 * else renders where it is. Agents of one team are gathered into one `team` item wherever
 * their rows fall, so a parallel build reads as one board. A stored turn from before lanes
 * named their team falls back to gathering adjacent cards.
 */
export function groupEvents(events: readonly WidgetTurnEvent[]): TranscriptItem[] {
  const tasks = new Map<string, TaskItem>()
  const lanes = new Set(events.filter((e) => e.type === 'agent').map((e) => e.id))
  // A run_agent spawns lane `<id>`; a run_agents team spawns `<id>~1`, `<id>~2`, …
  const spawned = (name: string, id: string) =>
    name === 'run_agent' ? lanes.has(`agent:${id}`) : name === 'run_agents' && [...lanes].some((l) => l.startsWith(`agent:${id}~`))
  const out: TranscriptItem[] = []
  const teams = new Map<string, TeamItem>()
  const teamFor = (id: string): TeamItem => {
    let team = teams.get(id)
    if (!team) {
      team = { kind: 'team', id: `team:${id}`, tasks: [] }
      teams.set(id, team)
      out.push(team)
    }
    return team
  }
  for (const ev of events) {
    if (ev.type === 'usage') continue
    if (ev.type === 'plan') {
      teamFor(ev.team).plan = ev
      continue
    }
    if (ev.type === 'agent') {
      const task: TaskItem = { kind: 'task', agent: ev, tools: [], rows: [] }
      tasks.set(ev.id, task)
      if (ev.team && ev.role !== 'verifier') teamFor(ev.team).tasks.push(task)
      else out.push(task)
      continue
    }
    // The builder's run_agent row says the same thing the card does — once is enough.
    if (ev.type === 'tool' && !ev.agent && ev.spawns && spawned(ev.name, ev.spawns)) continue
    const lane = (ev.type === 'tool' || ev.type === 'text' || ev.type === 'thinking') ? ev.agent : undefined
    if (lane) {
      const task = tasks.get(`agent:${lane}`)
      if (task) {
        if (ev.type === 'tool') task.tools.push(ev)
        task.rows.push(ev)
        continue
      }
    }
    out.push({ kind: 'event', event: ev })
  }
  // A lone agent is a card, not a team of one; a plan's board stands from the moment it exists.
  const unwrapped = out.flatMap((item): TranscriptItem[] => (item.kind === 'team' && !item.plan && item.tasks.length < 2 ? item.tasks : [item]))
  return withTeams(unwrapped)
}

export type LaneSegmentKind = 'think' | 'write' | 'tool' | 'text'

export interface LaneSegment {
  kind: LaneSegmentKind
  from: number
  to: number
}

function segmentKind(row: WidgetTurnEvent): LaneSegmentKind | null {
  if (row.type === 'thinking') return 'think'
  if (row.type === 'text') return 'text'
  if (row.type === 'tool') return row.name === 'write_file' || row.name === 'edit_file' || row.name === 'write_widget' ? 'write' : 'tool'
  return null
}

/**
 * What a lane spent its time on, for the board's bar: each row runs until the next one
 * begins, and neighbouring rows of one kind merge. Pure. Rows from before lanes stamped
 * their rows carry no time, and then there is nothing to divide: no segments.
 */
export function laneSegments(rows: readonly WidgetTurnEvent[], endAt: number): LaneSegment[] {
  const timed = rows
    .map((row) => ({ kind: segmentKind(row), at: (row as { at?: number }).at }))
    .filter((r): r is { kind: LaneSegmentKind; at: number } => r.kind !== null && typeof r.at === 'number')
  const out: LaneSegment[] = []
  timed.forEach((row, i) => {
    const to = i + 1 < timed.length ? timed[i + 1]!.at : endAt
    const last = out[out.length - 1]
    if (last?.kind === row.kind) last.to = to
    else out.push({ kind: row.kind, from: row.at, to })
  })
  return out.filter((s) => s.to > s.from)
}

/** Gather runs of 2+ consecutive model-subagent cards (not the verifier) into a team. */
function withTeams(items: TranscriptItem[]): TranscriptItem[] {
  const out: TranscriptItem[] = []
  let run: TaskItem[] = []
  const flush = () => {
    if (run.length >= 2) out.push({ kind: 'team', id: `team:${run[0]!.agent.id}`, tasks: run })
    else out.push(...run)
    run = []
  }
  for (const item of items) {
    // Only a card from before lanes named a team: a named one was already placed on purpose.
    if (item.kind === 'task' && item.agent.role !== 'verifier' && !item.agent.team) {
      run.push(item)
      continue
    }
    flush()
    out.push(item)
  }
  flush()
  return out
}

function clip(s: string, n = 64): string {
  return s.length > n ? `${s.slice(0, n - 1)}…` : s
}

/** `name(arg)` — the arg being the path / URL / query the tool was called with. */
export function toolTitle(ev: Extract<WidgetTurnEvent, { type: 'tool' }>): { name: string; arg: string } {
  const input = ev.input ?? {}
  const from = typeof input.from === 'string' ? input.from : ''
  const to = typeof input.to === 'string' ? input.to : ''
  let arg = toolInputLabel(input) || (from && to ? `${from} → ${to}` : '')
  if (ev.name === 'probe_url' && arg) {
    try {
      const u = new URL(arg)
      arg = `${u.hostname.replace(/^www\./, '')}${u.pathname === '/' ? '' : u.pathname}`
    } catch {
      /* keep */
    }
  }
  if (ev.name === 'run_js') {
    const note = typeof input.note === 'string' ? input.note.trim() : ''
    const code = typeof input.code === 'string' ? input.code : ''
    const first = code.split('\n').map((l) => l.trim()).find(Boolean) ?? ''
    return { name: ev.name, arg: clip(note || first, 72) }
  }
  if (ev.name === 'run_agents') {
    const n = typeof input.count === 'number' ? input.count : 0
    return { name: 'Team', arg: n ? `${n} agents` : '' }
  }
  if (ev.name === 'run_agent') {
    const role = typeof input.role === 'string' ? input.role : ''
    const task = typeof input.task === 'string' ? input.task : ''
    return { name: role ? `${role[0]!.toUpperCase()}${role.slice(1)}` : 'Agent', arg: clip(task, 80) }
  }
  if (ev.name === 'set_design') return { name: 'Widget design', arg: clip(String(input.purpose ?? ''), 80) }
  if (ev.name === 'check_draft') return { name: 'Dry run', arg: '' }
  if (ev.name === 'check_backend') return { name: 'Backend check', arg: '' }
  return { name: ev.name, arg: clip(arg) }
}

export interface ResultSummary {
  /** Short machine-ish text, e.g. "84 lines", "+4 −1", "200 · json · 1.2 KB". */
  text: string
  tone: 'ok' | 'error' | 'muted'
}

function fmtBytes(n: number): string {
  return n < 1024 ? `${n} B` : `${(n / 1024).toFixed(1)} KB`
}

/** The `⎿` line of a tool row. */
/** "1 line", "2 lines": the result labels are terminal English, like the tool names. */
const counted = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

export function resultSummary(ev: Extract<WidgetTurnEvent, { type: 'tool' }>): ResultSummary | null {
  if (ev.status === 'running') return null
  const meta = ev.meta ?? {}
  const tone: ResultSummary['tone'] = ev.status === 'error' ? 'error' : 'muted'
  if (ev.name === 'run_js' && ev.result) {
    const r = ev.result
    if (/^error:/i.test(r)) return { text: clip(r.replace(/^error:\s*/i, '').split('\n')[0]!.trim(), 120), tone: 'error' }
    const m = /result \(([^)]*)\):\s*([\s\S]*)$/.exec(r)
    if (m) {
      const value = m[2]!.trim().split('\n')[0]!.trim()
      return { text: clip(value || m[1]!, 120), tone }
    }
    const first = r.split('\n').find((l) => l.trim() && !/^console:/i.test(l))
    return first ? { text: clip(first.trim(), 120), tone } : { text: 'ok', tone }
  }
  if (ev.name === 'probe_url' && typeof meta.status === 'number') {
    const bits = [String(meta.status)]
    if (meta.json !== undefined) bits.push(meta.json ? 'json' : 'text')
    if (typeof meta.bytes === 'number') bits.push(fmtBytes(meta.bytes))
    return { text: bits.join(' · '), tone: meta.status >= 400 ? 'error' : tone }
  }
  if (ev.name === 'edit_file' && (typeof meta.added === 'number' || typeof meta.removed === 'number')) {
    return { text: `+${meta.added ?? 0} −${meta.removed ?? 0}`, tone }
  }
  if (ev.name === 'edit_file' && typeof meta.replacements === 'number') {
    return { text: meta.line ? `line ${meta.line}` : counted(meta.replacements, 'replacement'), tone }
  }
  if (ev.name === 'web_search' && Array.isArray(meta.results)) {
    return { text: counted(meta.results.length, 'result'), tone }
  }
  if (ev.name === 'search_public_apis' && typeof meta.lines === 'number') {
    return { text: counted(meta.lines, 'result'), tone }
  }
  if (ev.name === 'list_files' && typeof meta.lines === 'number') {
    return { text: counted(meta.lines, 'file'), tone }
  }
  if (typeof meta.lines === 'number') return { text: counted(meta.lines, 'line'), tone }
  const first = (ev.result ?? '').split('\n').find((l) => l.trim())
  if (first) return { text: clip(first.trim(), 120), tone }
  return ev.status === 'error' ? { text: 'error', tone: 'error' } : null
}

/** Total spend on a message: the stored usage, or the timeline's rows. */
export function messageUsage(m: WidgetChatMessage): TokenUsage | null {
  if (m.usage) return m.usage
  if (m.events?.length) {
    const u = sumTurnUsage(m.events)
    return u.inputTokens + u.outputTokens + u.cacheReadTokens + u.cacheWriteTokens > 0 ? u : null
  }
  return null
}

/** A run of the builder's own work (tool calls, reasoning, slice hand-overs) folded into
 *  one line — see compactWork. */
export interface WorkItem {
  kind: 'work'
  id: string
  events: WidgetTurnEvent[]
}

/** groupEvents' items after compactWork folded the builder's working rows. */
export type CompactItem = TranscriptItem | WorkItem

/** Rows that are the builder's working, not something said to the user. */
function isWorkRow(ev: WidgetTurnEvent): boolean {
  if (ev.type === 'tool' || ev.type === 'thinking') return !ev.agent
  return ev.type === 'slice'
}

/** A clean hand-over to a fresh worker is plumbing: the user should not notice it. Only a
 *  retry (the last attempt failed) is worth a line of its own. */
function isQuietSlice(ev: WidgetTurnEvent): boolean {
  return ev.type === 'slice' && ev.reason !== 'retry'
}

/**
 * Fold each run of the builder's own working rows — tool calls, its reasoning, slice
 * hand-overs — into one `work` item, so a long build reads as a few lines of conversation
 * (prose, the checklist, agent cards, one "worked on N files" line per stretch) instead of
 * hundreds of tool rows. A run needs 2+ tool calls to fold; a lone call stays a row. Quiet
 * slice dividers outside a fold are dropped. Pure.
 */
export function compactWork(items: readonly TranscriptItem[]): CompactItem[] {
  const out: CompactItem[] = []
  let run: WidgetTurnEvent[] = []
  const flush = () => {
    const tools = run.filter((e) => e.type === 'tool').length
    if (tools >= 2) out.push({ kind: 'work', id: `work:${run[0]!.id}`, events: run })
    else for (const ev of run) if (!isQuietSlice(ev)) out.push({ kind: 'event', event: ev })
    run = []
  }
  for (const item of items) {
    if (item.kind === 'event' && isWorkRow(item.event)) {
      run.push(item.event)
      continue
    }
    flush()
    out.push(item)
  }
  flush()
  return out
}

export type WorkCountKey = 'read' | 'wrote' | 'edited' | 'tested' | 'searched' | 'other'

export interface WorkSummary {
  counts: Partial<Record<WorkCountKey, number>>
  /** Distinct files written or edited. */
  files: number
  /** Lines written plus added by edits. */
  lines: number
  errors: number
  /** First row to last (ms), when the rows carry times. */
  ms: number | null
  /** The newest call still running, if any. */
  running: Extract<WidgetTurnEvent, { type: 'tool' }> | null
}

const WORK_KIND: Record<string, WorkCountKey> = {
  read_file: 'read',
  list_files: 'read',
  get_venue_doc: 'read',
  write_file: 'wrote',
  write_widget: 'wrote',
  edit_file: 'edited',
  move_file: 'edited',
  delete_file: 'edited',
  run_js: 'tested',
  check_draft: 'tested',
  check_backend: 'tested',
  probe_url: 'tested',
  web_search: 'searched',
  search_public_apis: 'searched'
}

/** What a folded run did, for its one-line header. Pure. */
export function workSummary(events: readonly WidgetTurnEvent[]): WorkSummary {
  const counts: WorkSummary['counts'] = {}
  const files = new Set<string>()
  let lines = 0
  let errors = 0
  let running: WorkSummary['running'] = null
  const times: number[] = []
  for (const ev of events) {
    const at = (ev as { at?: number }).at
    if (typeof at === 'number') times.push(at)
    if (ev.type !== 'tool') continue
    const key = WORK_KIND[ev.name] ?? 'other'
    counts[key] = (counts[key] ?? 0) + 1
    if (ev.status === 'error') errors++
    if (ev.status === 'running') running = ev
    if (key === 'wrote' || key === 'edited') {
      const path = typeof ev.input?.path === 'string' ? ev.input.path : ''
      if (path) files.add(path)
      if (key === 'wrote' && ev.meta?.lines) lines += ev.meta.lines
      if (key === 'edited' && ev.meta?.added) lines += ev.meta.added
    }
  }
  const ms = times.length >= 2 ? Math.max(...times) - Math.min(...times) : null
  return { counts, files: files.size, lines, errors, ms, running }
}
