// How the transcript reads a chat message: which timeline to show (the live one while a
// turn streams, the stored one after, a synthesized one for turns recorded before
// timelines existed), how rows nest under a subagent's card, and the one-line labels a
// tool row prints. Pure, so the Vue components stay thin and the rules are testable.

import type { WidgetChatMessage } from '~/widgets/db'
import type { TokenUsage } from '~/codegen/usage'
import { sumTurnUsage, type WidgetTurnEvent } from '~/codegen/turnEvents'
import { toolInputLabel } from '~/codegen/activity'
import { parseAssistantOptions } from '~/codegen/widgetPrompt'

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

export type TranscriptItem =
  | { kind: 'event'; event: WidgetTurnEvent }
  | { kind: 'task'; agent: Extract<WidgetTurnEvent, { type: 'agent' }>; tools: Extract<WidgetTurnEvent, { type: 'tool' }>[] }

/** Rows in display order: tool rows tagged with an agent nest under that agent's card
 *  (`agent:<lane>` — the recorder's deterministic id); usage rows are not rows;
 *  everything else renders where it is. */
export function groupEvents(events: readonly WidgetTurnEvent[]): TranscriptItem[] {
  const tasks = new Map<string, Extract<TranscriptItem, { kind: 'task' }>>()
  const out: TranscriptItem[] = []
  for (const ev of events) {
    if (ev.type === 'usage') continue
    if (ev.type === 'agent') {
      const task = { kind: 'task' as const, agent: ev, tools: [] }
      tasks.set(ev.id, task)
      out.push(task)
      continue
    }
    if (ev.type === 'tool' && ev.agent) {
      const task = tasks.get(`agent:${ev.agent}`)
      if (task) {
        task.tools.push(ev)
        continue
      }
    }
    out.push({ kind: 'event', event: ev })
  }
  return out
}

function host(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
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
  if (ev.name === 'run_agent') {
    const role = typeof input.role === 'string' ? input.role : ''
    const task = typeof input.task === 'string' ? input.task : ''
    return { name: role ? `${role[0]!.toUpperCase()}${role.slice(1)}` : 'Agent', arg: clip(task, 80) }
  }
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
