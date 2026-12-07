// The builder agent's own console: `run_js` executes JavaScript in the widget's
// hidden REPL frame (the same ctx a widget gets — every connected venue through
// ctx.data.*, ctx.data.http(), state) so the agent can look something up, compute
// or fetch data and answer in chat instead of building; `plot_data` draws the
// numbers inline in the transcript. Pure contracts + formatting; execution lives in
// the browser (BYOK: the loop runs there; platform: the loop parks a request on the
// job row and polls — see PendingBrowserTool).

import type { ToolDef } from './widgetToolLoop'

export const RUN_JS_TIMEOUT_MS = 20_000
export const RUN_JS_RESULT_MAX_CHARS = 6_000
export const RUN_JS_CODE_MAX_CHARS = 20_000
export const PLOT_MAX_SERIES = 8
export const PLOT_MAX_POINTS = 2_000

export const RUN_JS_TOOL: ToolDef = {
  name: 'run_js',
  description:
    "Run JavaScript in this widget's own console (an async function body; `return` a value) to fetch, inspect or compute data without changing the widget. The same `ctx` the widget gets is in scope: ctx.data.history/subscribe/query/feed/http(), connected venues, ctx.state. console.log output and the returned value come back as text (6000 chars max; return small summaries, not raw dumps). Use it to answer questions, check a live value, test a call before building, or prepare numbers for plot_data. 20 s timeout. Needs the user's browser open. This console is NOT the running widget: ctx.files writes (save/pick/remove) are refused here even for the owner, and ctx.files.download does not save — it answers { dryRun: true, size } — so test the bytes here, never conclude from this console that a file API fails in the widget.",
  input_schema: {
    type: 'object',
    properties: {
      code: { type: 'string', description: 'The body of an async function. Use `return` for the result.' },
      note: { type: 'string', description: 'Five words on what this run is for (shown to the user).' }
    },
    required: ['code']
  }
}

export const PLOT_DATA_TOOL: ToolDef = {
  name: 'plot_data',
  description:
    'Draw a small chart inline in the chat from numbers you already have (from run_js, a probe or the conversation). Up to 8 series × 2000 points. Use it when the user asks to see, compare or plot data and does not need a widget for it.',
  input_schema: {
    type: 'object',
    properties: {
      title: { type: 'string' },
      type: { type: 'string', enum: ['line', 'bar', 'area', 'scatter'] },
      x: { type: 'array', items: { type: ['string', 'number'] }, description: 'Category labels or x values, one per point.' },
      series: {
        type: 'array',
        items: {
          type: 'object',
          properties: { name: { type: 'string' }, values: { type: 'array', items: { type: 'number' } } },
          required: ['name', 'values']
        }
      },
      unit: { type: 'string', description: 'Y-axis unit, e.g. "USD", "%", "°C".' }
    },
    required: ['type', 'series']
  }
}

export type PlotType = 'line' | 'bar' | 'area' | 'scatter'
export interface PlotSeries {
  name: string
  values: number[]
}
export interface PlotSpec {
  title?: string
  type: PlotType
  x?: (string | number)[]
  series: PlotSeries[]
  unit?: string
}

/** Validate + cap a plot_data input (or a `{ plot }` returned from run_js). Null when unusable. */
export function parsePlotSpec(input: unknown): PlotSpec | null {
  if (!input || typeof input !== 'object') return null
  const i = input as Record<string, unknown>
  const type = i.type === 'bar' || i.type === 'area' || i.type === 'scatter' ? i.type : i.type === 'line' ? 'line' : null
  if (!type || !Array.isArray(i.series)) return null
  const series: PlotSeries[] = []
  for (const raw of i.series) {
    if (series.length >= PLOT_MAX_SERIES) break
    if (!raw || typeof raw !== 'object') continue
    const s = raw as { name?: unknown; values?: unknown }
    if (!Array.isArray(s.values)) continue
    const values = s.values.slice(0, PLOT_MAX_POINTS).map((v) => (typeof v === 'number' && Number.isFinite(v) ? v : Number.NaN))
    if (!values.some((v) => !Number.isNaN(v))) continue
    series.push({ name: String(s.name ?? `series ${series.length + 1}`).slice(0, 60), values })
  }
  if (!series.length) return null
  const spec: PlotSpec = { type, series }
  if (typeof i.title === 'string' && i.title.trim()) spec.title = i.title.trim().slice(0, 120)
  if (typeof i.unit === 'string' && i.unit.trim()) spec.unit = i.unit.trim().slice(0, 16)
  if (Array.isArray(i.x)) {
    spec.x = i.x.slice(0, PLOT_MAX_POINTS).map((v) => (typeof v === 'number' ? v : String(v).slice(0, 40)))
  }
  return spec
}

export interface ReplEvalOutcome {
  ok: boolean
  /** Serialized return value (or the error message). */
  value: string
  kind?: string
  /** Captured console lines, in order. */
  logs?: string[]
  /** A plot the code returned as `{ plot: … }`, already validated. */
  plot?: PlotSpec | null
}

/** The tool-result text the model reads for a run_js call. */
export function formatEvalResult(out: ReplEvalOutcome): string {
  const parts: string[] = []
  if (out.logs?.length) parts.push(`console:\n${out.logs.join('\n')}`)
  if (out.ok) parts.push(`result (${out.kind ?? typeof out.value}): ${out.value || 'undefined'}`)
  else parts.push(`error: ${out.value}`)
  if (out.plot) parts.push(`(plotted ${out.plot.series.length} series as a ${out.plot.type} chart in the chat)`)
  const text = parts.join('\n\n')
  return text.length > RUN_JS_RESULT_MAX_CHARS ? `${text.slice(0, RUN_JS_RESULT_MAX_CHARS)}\n…(truncated — return a smaller summary)` : text
}

/** Pull a `{ plot: … }` out of a serialized return value, if the code returned one. */
export function plotFromValue(value: string): PlotSpec | null {
  if (!value || value[0] !== '{') return null
  try {
    const parsed = JSON.parse(value) as { plot?: unknown }
    return parsed && typeof parsed === 'object' && 'plot' in parsed ? parsePlotSpec(parsed.plot) : null
  } catch {
    return null
  }
}

/**
 * Platform mode: the loop runs server-side but the console is in the user's tab.
 * The loop parks this on the job row (`widget_build_jobs.pending_tool`), the tab
 * executes and answers through /api/widgets/jobs/:id/tool-result, the loop polls.
 * First answer wins; a timeout is an error result, never a retry.
 */
/** What a loop may ask the tab for. `check_draft` is the verifier's, never the model's: run
 *  the draft this tab was streamed and say what breaks (~/widgets/draftCheck). */
export type BrowserToolName = 'run_js' | 'check_draft'

export interface PendingBrowserTool {
  toolUseId: string
  name: BrowserToolName
  input: Record<string, unknown>
  askedAt: number
  result?: string
  answeredAt?: number
}

/** What reaches the tab (wire record or row mirror + job id): everything it needs to answer. */
export interface BrowserToolAsk {
  jobId: string
  toolUseId: string
  name: BrowserToolName
  input: Record<string, unknown>
}

export const BROWSER_TOOL_POLL_MS = 500
export const BROWSER_TOOL_TIMEOUT_MS = 30_000
export const BROWSER_TOOL_TIMEOUT_RESULT =
  'error: no browser answered within 30 s — run_js needs the user\'s tab open on this widget. Answer from what you already know, or ask the user to keep the widget open and try again.'

export function isPendingBrowserTool(raw: unknown): raw is PendingBrowserTool {
  if (!raw || typeof raw !== 'object') return false
  const r = raw as Partial<PendingBrowserTool>
  return typeof r.toolUseId === 'string' && (r.name === 'run_js' || r.name === 'check_draft') && !!r.input && typeof r.input === 'object' && typeof r.askedAt === 'number'
}
