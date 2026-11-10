// Replay a platform build stream into a turn recorder — the client half of following a
// build slice live (/api/widgets/jobs/:id/continue).
//
// The generate route's stream is consumed by useAnthropicStream, whose callbacks the widget
// AI wires into a recorder one by one. A continued slice carries the SAME wire format
// (activity records interleaved with the builder's prose, TURN_RESET between rounds), but
// nobody commits anything from it — the server persists the turn — so all the client needs
// is the timeline. This module is that mapping, once, pure: bytes in, recorder calls out,
// plus the stream's terminal outcome. DOM-free and SDK-free so it is unit-testable.

import { ACTIVITY_MARKER, type ActivityEvent } from './activity'
import type { TurnRecorder, WidgetTurnEvent } from './turnEvents'
import { USAGE_MARKER } from './usage'

const TURN_RESET = '\f'

export interface ReplayOutcome {
  /** The slice handed over again — drive the next one. */
  continued: { jobId: string; slice?: number } | null
  /** The turn finished and was persisted server-side. */
  persisted: { versionId?: string | null } | null
  /** A terminal error frame. */
  failure: Extract<ActivityEvent, { t: 'error' }> | null
  /** The clean end-of-stream marker arrived. */
  done: boolean
}

export interface ActivityReplayer {
  /** Feed decoded text from the response body. */
  feed: (chunk: string) => void
  /** The body ended: flush what is left. */
  end: () => void
  readonly outcome: ReplayOutcome
}

/**
 * `recorder()` is read on every record so the caller can swap recorders when a `snapshot`
 * arrives (`onSnapshot` hands over the slice's starting timeline to seed a new one).
 */
export function createActivityReplayer(opts: {
  recorder: () => TurnRecorder
  onSnapshot?: (events: WidgetTurnEvent[]) => void
  /** Every record, after it was applied (phase, widget tree, …). */
  onEvent?: (ev: ActivityEvent) => void
}): ActivityReplayer {
  let pending = ''
  // Prose after the usage marker is the transport's trailer, never text.
  let trailer = false
  const outcome: ReplayOutcome = { continued: null, persisted: null, failure: null, done: false }

  const apply = (ev: ActivityEvent) => {
    const r = opts.recorder()
    switch (ev.t) {
      case 'snapshot':
        opts.onSnapshot?.(Array.isArray(ev.events) ? ev.events : [])
        break
      case 'thinking':
        r.thinking(ev.d)
        break
      case 'ack':
        r.ack(ev.d)
        break
      case 'plan':
        r.plan(ev.plan)
        break
      case 'tool': {
        const input = (ev.args ?? { path: ev.input ?? '' }) as Record<string, unknown>
        if (ev.done) r.toolEnd({ id: ev.id, name: ev.name, input, ok: ev.ok, result: ev.result, meta: ev.meta, ms: ev.ms, agent: ev.agent })
        else r.toolStart({ id: ev.id, name: ev.name, input, agent: ev.agent })
        break
      }
      case 'agent': {
        const { t: _t, ...agent } = ev
        r.agent(agent)
        break
      }
      case 'agent-log': {
        const { t: _t, ...line } = ev
        r.agentLog(line)
        break
      }
      case 'search': {
        const id = ev.id ?? ev.query ?? 'web-search'
        if (ev.done) r.searchEnd({ id, results: ev.results ?? [], error: ev.error, agent: ev.agent })
        else r.searchStart({ id, query: ev.query, agent: ev.agent })
        break
      }
      case 'todo':
        r.todo(ev.items)
        break
      case 'plot':
        r.plot(ev.spec)
        break
      case 'usage':
        r.usage(
          { inputTokens: ev.input, outputTokens: ev.output, cacheReadTokens: ev.cacheRead, cacheWriteTokens: ev.cacheWrite },
          { round: ev.round, agent: ev.agent }
        )
        break
      case 'widget-delta':
        // The builder opened a file: its write row starts running now (as in the tab's own turn).
        r.writeStream(ev.path ?? '')
        break
      case 'continue':
        outcome.continued = { jobId: ev.jobId, slice: ev.slice }
        break
      case 'persisted':
        outcome.persisted = { versionId: ev.versionId }
        break
      case 'error':
        outcome.failure = ev
        break
      case 'done':
        outcome.done = true
        break
      default:
        break
    }
    opts.onEvent?.(ev)
  }

  const text = (raw: string) => {
    if (trailer || !raw) return
    let body = raw
    const u = body.indexOf(USAGE_MARKER)
    if (u >= 0) {
      body = body.slice(0, u)
      trailer = true
    }
    const parts = body.split(TURN_RESET)
    parts.forEach((part, i) => {
      if (i > 0) opts.recorder().textBoundary()
      if (part) opts.recorder().text(part)
    })
  }

  return {
    feed(chunk: string) {
      // In arrival order: the prose between two records lands between them, so a round's
      // narration precedes the tool rows it introduces and a reasoning block opens where it
      // began. A record whose terminating newline has not arrived yet waits for the next chunk.
      let buf = pending + chunk
      pending = ''
      for (;;) {
        const m = buf.indexOf(ACTIVITY_MARKER)
        if (m < 0) {
          text(buf)
          return
        }
        if (m > 0) text(buf.slice(0, m))
        const nl = buf.indexOf('\n', m + 1)
        if (nl < 0) {
          pending = buf.slice(m)
          return
        }
        try {
          apply(JSON.parse(buf.slice(m + 1, nl)) as ActivityEvent)
        } catch {
          // truncated / malformed record — drop it
        }
        buf = buf.slice(nl + 1)
      }
    },
    end() {
      // An unterminated record at the very end is junk (see drainActivity).
      pending = ''
    },
    get outcome() {
      return outcome
    }
  }
}
