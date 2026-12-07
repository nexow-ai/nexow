// Structured "activity" events surfaced DURING widget codegen so the UI can show
// what the model is doing — thinking (summarized), reading a venue reference doc,
// writing the module, repairing — instead of a blank "// Generating…" pause. This
// is why the creator used to feel frozen: thinking + get_venue_doc turns are silent
// on the text channel, so nothing rendered until the code arrived.
//
// DOM-free and SDK-free so the client transport, the shared tool loop AND the Nitro
// proxy route share one vocabulary (mirrors usage.ts).
//
// Wire format (platform proxy → browser): the proxy interleaves activity records
// into the SAME text stream that carries the code. The record vocabulary is the union
// below — phase / thinking / tool (start + end, with id, bounded args, ok, result, meta,
// ms) / agent (a lane: the verifier or a subagent) / search / todo / usage (per round)
// / widget-delta / widget-append / widget / done / error. EXTENSIONS ARE ADDITIVE: a
// deployed older client ignores record kinds and fields it does not know (its dispatch
// reads named fields and has no default branch), so a new server may always emit more
// than an old client reads — never less, and never a changed meaning.
//
// Records of the same text stream:  Each record is ACTIVITY_MARKER
// (ASCII "record separator", which can never appear in generated source) + compact
// JSON + '\n'. JSON.stringify escapes every control char (U+0000–U+001F) as \uXXXX,
// so a record body can never contain a raw marker, TURN_RESET ('\f'), USAGE_MARKER
// ('\x1f') or a literal newline — the client splits records out unambiguously BEFORE
// the code text reaches sanitizeCode / the turn-reset / usage-trailer logic. A server
// that emits no records parses identically to plain text (backward compatible).

import type { WidgetTodoItem, WidgetToolMeta, WidgetTurnEvent } from './turnEvents'
import type { PlotSpec } from './replTool'
import type { TurnTimings } from './turnTimings'
import type { TokenUsage } from './usage'

/** Characters of a tool result carried on the wire — the row shows a summary; the model
 *  already read the whole thing. */
export const TOOL_RESULT_WIRE_CHARS = 600

export type ActivityPhase =
  | 'idle'
  | 'thinking'
  | 'reading-docs'
  | 'writing'
  | 'repairing'
  | 'done'
  | 'error'

/** A single phase transition the loop can announce (subset of ActivityPhase). */
export type ActivityLoopPhase = 'thinking' | 'reading-docs' | 'writing' | 'repairing'

/** One concurrent worker of a build (today: the verifier that lints + probes the
 *  written module while the model finishes its prose). `id` names the lane;
 *  `count` is how many endpoints a working verifier is probing; `issues` is what
 *  a finished one found (0 = clean). Rendered as an agent lane in the builder tab. */
export interface AgentActivity {
  /** The lane: 'verifier', or a subagent's run_agent tool_use id. */
  id: string
  /** 'stopped': the owner stopped this lane (its team carried on). */
  state: 'working' | 'done' | 'failed' | 'stopped'
  /** What kind of lane; absent on old streams (= the verifier). 'build' = a parallel
   *  build agent writing the files it owns. */
  role?: 'research' | 'review' | 'verifier' | 'build'
  /** A subagent's task, shortened. */
  title?: string
  count?: number
  issues?: number
  /** A finished subagent: output tokens it spent, wall time, and the head of its report. */
  tokens?: number
  ms?: number
  summary?: string
  /** A build agent's owned files (paths, or folders ending in '/'). */
  files?: string[]
  /** What a working lane is doing right now (thinking / reading-docs / writing). */
  phase?: ActivityLoopPhase
  /** Model rounds the lane has spent so far. */
  rounds?: number
  /** The team this lane runs in: the planned team, a run_agents call, or the round of
   *  several run_agent calls. What gathers agents onto one board. */
  team?: string
  /** When the lane really started (epoch ms): after a planned team's stagger, not at its
   *  admission. The board's time axis. */
  at?: number
  /** A finished subagent's whole spend (all buckets), and the model it ran on (the
   *  billing id — `-fast` for Turbo), so the board can show what each agent cost. */
  usage?: TokenUsage
  model?: string
  /** Start to its first stream event (ms). */
  firstByteMs?: number
}

/** A planned team, announced before its agents start so the board can show them waiting. */
export interface PlanActivity {
  team: string
  title: string
  agents: { id: string; title: string; files: string[] }[]
}

/** One line of a subagent's live log: its prose, its reasoning, a round boundary, the
 *  file it started writing, or the line it is writing now. Rendered inside the agent's
 *  task card — the builder's own text and thinking channels never carry a child's. */
export interface AgentLogActivity {
  /** The lane (the run_agent tool_use id). */
  id: string
  kind: 'text' | 'thinking' | 'boundary' | 'write' | 'phase' | 'code'
  /** The delta (text / thinking). */
  d?: string
  /** The file a 'write' opened, or the file a 'code' line is from. */
  path?: string
  /** What the lane is doing now ('phase'). The lane's lifecycle stays on `agent` records —
   *  one 'working' when it starts, one 'done'/'failed' when it ends. */
  phase?: ActivityLoopPhase
  /** The last line written ('code'): a throttled tail, live only, never the file. */
  line?: string
  /** Lines of that file written so far ('code'). */
  lines?: number
}

export type ActivityEvent =
  | { t: 'phase'; phase: ActivityPhase }
  | { t: 'thinking'; d: string }
  // `agent` attributes a tool run to a concurrent lane (e.g. the verifier's own
  // probes) — absent means the main builder, which keeps old streams parsing.
  // `input` is the human label (kept for old clients); `id` is the tool_use id, `args`
  // the bounded structured input (see turnEvents.boundToolInput), and the end record
  // carries `ok`, `ms`, a capped `result` and structured `meta` for the transcript row.
  | {
      t: 'tool'
      name: string
      input?: string
      done?: boolean
      agent?: string
      id?: string
      args?: Record<string, unknown>
      ok?: boolean
      ms?: number
      result?: string
      meta?: WidgetToolMeta
    }
  // A concurrent build agent changed state (see AgentActivity).
  | ({ t: 'agent' } & AgentActivity)
  // A subagent's live log line (see AgentLogActivity). Its own kind, not a tagged
  // 'thinking'/'text': an older client would paint a child's reasoning into the builder's.
  | ({ t: 'agent-log' } & AgentLogActivity)
  // The front door's acknowledgement, streamed before the builder has said anything. Its
  // own kind because it is not the builder's reply: it must not reach the text channel,
  // which is what gets parsed for the turn's final answer and options.
  | { t: 'ack'; d: string }
  // A planned team was accepted (see PlanActivity).
  | { t: 'plan'; plan: PlanActivity }
  // Where the turn's time went (see turnTimings), once it settles.
  | { t: 'timing'; timings: TurnTimings }
  // The model declared the widget's HTTP API (write_api_spec). The client that commits the
  // turn also saves the spec; a server-finished turn stores it on the head instead.
  | { t: 'api-spec'; spec: unknown }
  // This slice of a long build ended and the turn CONTINUES server-side from its
  // checkpoint (a fresh worker, a fresh clock) — not a failure, not the end. The client
  // follows the job (and may drive the next slice itself via /api/widgets/jobs/:id/continue).
  | { t: 'continue'; jobId: string; slice?: number }
  // A continued slice finished the turn and persisted it server-side: the version and the
  // chat turn arrive through replication. Carries the version id for the hand-over.
  | { t: 'persisted'; versionId?: string | null }
  // A continued slice's starting timeline (the earlier slices' rows, as resumed): a client
  // following the job replaces what it shows with this, then applies the live records.
  | { t: 'snapshot'; events: WidgetTurnEvent[] }
  // A web_search server-tool call: the `start` record carries the query; the `done`
  // record carries the results (or an error). Emitted by the platform proxy so the
  // browser records the same web searches BYOK mode observes from the SDK directly.
  | { t: 'search'; query?: string; results?: { title: string; url: string }[]; error?: string; done?: boolean; id?: string; agent?: string }
  // The model replaced its todo list (set_todos) — rendered as a checklist, in place.
  | { t: 'todo'; items: WidgetTodoItem[] }
  // One model round's token usage, live (the \x1f trailer stays the authoritative total).
  | { t: 'usage'; round: number; agent?: string; input: number; output: number; cacheRead: number; cacheWrite: number }
  // Incremental write_widget tool input as it streams in (chat mode). The partial
  // module source rides in the record body; JSON.stringify escapes its newlines/
  // braces so it can never be mistaken for surrounding text or another marker.
  //
  // Two shapes, because one of them used to be the whole stream. 'widget-delta'
  // OPENS a module (the consumer's buffer becomes exactly `code`); 'widget-append'
  // EXTENDS the open one. Sending a snapshot per chunk — which is what the SDK's
  // inputJson event hands you — made the bytes on the wire grow as the square of the
  // module size, so a large widget's build drowned in its own progress reports (see
  // WidgetCodePatch in codegen/widgetToolLoop.ts). A round emits one 'widget-delta'
  // followed by many 'widget-append'. `path` names the file being written (write_file).
  | { t: 'widget-delta'; code: string; path?: string }
  | { t: 'widget-append'; d: string }
  // The chat's write_widget tool produced a complete module. The full source rides
  // in the record body; JSON.stringify escapes its newlines/braces so it can never
  // be mistaken for the surrounding code text or another marker.
  // `files` rides alongside for a widget with a tree; `code` stays the ENTRY module so a
  // client on an older deploy still gets something runnable rather than nothing. This
  // record is the authoritative end-of-turn resync — O(repo) exactly once — which is what
  // makes a dropped delta, a reconnect and the detached sweep path all converge.
  | { t: 'widget'; code: string; files?: { path: string; code: string }[] }
  // The stream reached its natural end. Emitted LAST on every successful platform
  // response so the browser can tell "the model finished" from "the connection died
  // before it said anything" — see the `error` record below for why that mattered.
  // The model drew a chart inline (plot_data / a `{ plot }` from run_js) — see replTool.ts.
  | { t: 'plot'; spec: PlotSpec }
  // The server-side loop needs the TAB to run something (run_js): the console the
  // call needs is the widget's REPL frame in the browser. The tab executes and answers
  // through /api/widgets/jobs/:id/tool-result; the loop polls the job row meanwhile.
  | { t: 'browser-tool'; jobId: string; toolUseId: string; name: 'run_js' | 'check_draft'; input: Record<string, unknown> }
  | { t: 'done' }
  // A keepalive from a long build stream with nothing else to say (BUILD_STREAM_KEEPALIVE_MS):
  // it carries no meaning — its bytes reset the client's stall window, nothing more.
  | { t: 'ping' }
  // A terminal upstream failure that happened AFTER the response headers went out.
  // Streaming routes answer 200 the moment they open the stream, so from then on an
  // HTTP status can no longer be sent: erroring the stream instead produced a
  // truncated (often ZERO-byte) 200, which every client read as a successful empty
  // answer — a blank chat bubble with no error and no Retry. The mapped error
  // therefore rides IN BAND and the client re-types it (see aiErrorFromFrame).
  | { t: 'error'; status: number; code?: string; message?: string; balance?: number }

/** ASCII record separator — distinct from USAGE_MARKER ('\x1f') and TURN_RESET ('\f'). */
export const ACTIVITY_MARKER = '\x1e'

export function encodeActivity(ev: ActivityEvent): string {
  return ACTIVITY_MARKER + JSON.stringify(ev) + '\n'
}

export interface DrainedActivity {
  /** Parsed activity records found, in order. */
  events: ActivityEvent[]
  /** Non-activity bytes safe to treat as code now (records stripped; still carries
   *  TURN_RESET / USAGE_MARKER, handled downstream). */
  text: string
  /** Trailing bytes to carry into the next chunk — an incomplete activity record
   *  (marker seen, terminating newline not yet). */
  rest: string
}

/** Pull complete activity records out of a raw stream buffer. Bytes that are NOT
 *  part of a record pass through untouched as `text`. A marker with no terminating
 *  newline yet is held back in `rest` so a half-arrived record is never shown as
 *  code. Malformed records are dropped, never thrown. */
export function drainActivity(buffer: string): DrainedActivity {
  const events: ActivityEvent[] = []
  let text = ''
  let i = 0
  while (i < buffer.length) {
    const m = buffer.indexOf(ACTIVITY_MARKER, i)
    if (m < 0) {
      text += buffer.slice(i)
      break
    }
    text += buffer.slice(i, m)
    const nl = buffer.indexOf('\n', m + 1)
    if (nl < 0) return { events, text, rest: buffer.slice(m) }
    try {
      events.push(JSON.parse(buffer.slice(m + 1, nl)) as ActivityEvent)
    } catch {
      // truncated / malformed record — drop it
    }
    i = nl + 1
  }
  return { events, text, rest: '' }
}

/** First path segment of a venue doc path, e.g. 'oanda/v20/…' → 'oanda'. Used to
 *  label "Reading OANDA reference…" from a get_venue_doc call. */
export function venueFromDocPath(path: string): string {
  const seg = String(path || '').split('/')[0] ?? ''
  return seg.trim()
}

/**
 * The human-facing label for a tool call: the doc path for get_venue_doc, the URL
 * for probe_url, the query for search_public_apis.
 *
 * Shared by all three executors (Nitro route, widgets:build sweep, BYOK client)
 * because the platform transport replays tool activity with whatever label it was
 * given carried in `path`, whatever the tool actually was (see useAnthropicStream) —
 * so every reader has to accept all three keys, and a tool whose parameter is missing
 * here renders as a blank chip rather than failing loudly.
 */
export function toolInputLabel(input: unknown): string {
  const i = (input ?? {}) as { path?: unknown; url?: unknown; query?: unknown; purpose?: unknown }
  return String(i.path ?? i.url ?? i.query ?? (typeof i.purpose === 'string' ? i.purpose.slice(0, 400) : ''))
}
