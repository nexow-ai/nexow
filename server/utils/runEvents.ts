// A run's step timeline — LoopEvents recorded into a bounded AgentRunEvent list (the
// run card's data). Shared by the legacy agents runner and widget-app agents
// (widgetApps/declaredAgents.ts); a leaf on purpose, so recording a timeline never
// imports a runner.

import type { Json } from '~/types/database.types'
import type { LoopEvent } from '~/copilot/copilotAgentLoop'
import type { AgentRunEvent } from '~/agents/runContract'

const EVENT_INPUT_MAX_CHARS = 500
const EVENT_RESULT_MAX_CHARS = 1000
const EVENTS_MAX_ENTRIES = 200
const EVENTS_MAX_JSON_CHARS = 64_000
const EVENT_TEXT_MAX_CHARS = 4000

function uid(): string {
  return crypto.randomUUID()
}

/** Record LoopEvents into a bounded AgentRunEvent timeline (the run card's data). */
export function makeRunEventRecorder() {
  const events: AgentRunEvent[] = []
  const byKey = new Map<string, AgentRunEvent>()
  let finalText = ''

  const push = (key: string, ev: AgentRunEvent) => {
    byKey.set(key, ev)
    if (events.length < EVENTS_MAX_ENTRIES) events.push(ev)
    return ev
  }

  const onEvent = (ev: LoopEvent): void => {
    switch (ev.kind) {
      case 'text-start':
        push(ev.blockKey, { id: uid(), type: 'text', text: '' })
        break
      case 'text-delta': {
        const e = byKey.get(ev.blockKey)
        if (e?.type === 'text' && e.text.length < EVENT_TEXT_MAX_CHARS) e.text += ev.delta
        finalText += ev.delta
        break
      }
      case 'search-start':
        push(ev.toolUseId, { id: uid(), type: 'search', status: 'running', query: ev.query, results: [] })
        break
      case 'search-result': {
        const e = byKey.get(ev.toolUseId) ?? push(ev.toolUseId, { id: uid(), type: 'search', status: 'running', query: ev.query, results: [] })
        if (e.type === 'search') {
          e.status = ev.error ? 'error' : 'done'
          e.results = ev.results.slice(0, 10)
        }
        break
      }
      case 'tool-start':
        push(ev.toolUseId, { id: uid(), type: 'tool', name: ev.name, status: 'running' })
        break
      // tool-run / tool-result create the entry when missing: a tool_use block
      // that only materialized in the FINAL message (no streamed block_start)
      // still ran and must not vanish from the record.
      case 'tool-run': {
        const e = byKey.get(ev.toolUseId) ?? push(ev.toolUseId, { id: uid(), type: 'tool', name: ev.name, status: 'running' })
        if (e.type === 'tool') {
          const json = JSON.stringify(ev.input ?? {})
          e.input = json.length > EVENT_INPUT_MAX_CHARS
            ? { note: `input truncated (${json.length} chars)` }
            : (ev.input ?? {})
        }
        break
      }
      case 'tool-result': {
        const e = byKey.get(ev.toolUseId) ?? push(ev.toolUseId, { id: uid(), type: 'tool', name: ev.name, status: 'running' })
        if (e.type === 'tool') {
          e.status = ev.result.isError ? 'error' : 'done'
          e.result = ev.result.content.slice(0, EVENT_RESULT_MAX_CHARS)
        }
        break
      }
      default:
        break
    }
  }

  /** The bounded, JSON-safe timeline (call once, at persist time). */
  const settled = (): Json => {
    let out = events
    if (JSON.stringify(out).length > EVENTS_MAX_JSON_CHARS) {
      // Drop text bodies first (the summary column carries the report), then clamp.
      out = out.map((e) => (e.type === 'text' ? { ...e, text: e.text.slice(0, 400) } : e))
      while (out.length > 20 && JSON.stringify(out).length > EVENTS_MAX_JSON_CHARS) {
        out = out.slice(0, out.length - 10)
      }
    }
    return JSON.parse(JSON.stringify(out)) as Json
  }

  return { onEvent, settled, text: () => finalText }
}
