// The widget's console, for the builder agent's run_js tool.
//
// A `WidgetsTerminal` (the hidden REPL frame the Logs tab uses) registers itself here
// while the chat is busy; run_js calls — from the in-browser loop (BYOK) or parked by
// the server-side loop (platform, see replTool.ts#PendingBrowserTool) — execute through
// it, with console output captured and a returned `{ plot }` turned into an inline
// chart. Plain module state: the registry outlives any one component.

import type { WidgetEvalResult } from '~/composables/widgets/useWidgetBridge'
import type { WidgetLogEntry } from '~/widgets/db'
import { checkDraft, encodeFindings } from '~/widgets/draftCheck'
import {
  RUN_JS_CODE_MAX_CHARS,
  formatEvalResult,
  parsePlotSpec,
  type BrowserToolAsk,
  type PlotSpec,
  type ReplEvalOutcome
} from '~/codegen/replTool'

export interface WidgetConsoleRunner {
  run: (source: string) => Promise<WidgetEvalResult>
}

const runners = new Map<string, WidgetConsoleRunner>()
const waiters = new Map<string, Array<(r: WidgetConsoleRunner) => void>>()
const captures = new Map<string, string[]>()
/** Calls this tab already answered (the wire record and the row mirror can both carry one). */
const answered = new Set<string>()
/** One run at a time per widget: the console's output capture is per widget, and two
 *  overlapping runs would interleave each other's console lines. */
const chains = new Map<string, Promise<unknown>>()

export const NO_CONSOLE_RESULT =
  "error: this widget's console is not open in the browser — keep the widget open while asking, or answer from what you already know."
export const CONSOLE_WAIT_MS = 8_000
/** A returned `{ plot }` crosses the frame boundary as JSON behind this marker. */
export const CONSOLE_PLOT_MARKER = '__NXPLOT__'

export function registerWidgetConsole(widgetId: string, runner: WidgetConsoleRunner): void {
  runners.set(widgetId, runner)
  const waiting = waiters.get(widgetId) ?? []
  waiters.delete(widgetId)
  for (const resolve of waiting) resolve(runner)
}

export function unregisterWidgetConsole(widgetId: string, runner?: WidgetConsoleRunner): void {
  if (runner && runners.get(widgetId) !== runner) return
  runners.delete(widgetId)
}

export function hasWidgetConsole(widgetId: string): boolean {
  return runners.has(widgetId)
}

/** The frame's console output while a run is in flight — the Terminal forwards its log events here. */
export function noteWidgetConsoleLog(widgetId: string, entry: WidgetLogEntry): void {
  const buf = captures.get(widgetId)
  if (!buf) return
  buf.push(entry.level === 'log' ? entry.message : `[${entry.level}] ${entry.message}`)
  if (buf.length > 200) buf.splice(0, buf.length - 200)
}

function awaitRunner(widgetId: string, waitMs: number): Promise<WidgetConsoleRunner | null> {
  const now = runners.get(widgetId)
  if (now) return Promise.resolve(now)
  return new Promise((resolve) => {
    const list = waiters.get(widgetId) ?? []
    const timer = setTimeout(() => {
      const left = waiters.get(widgetId) ?? []
      waiters.set(widgetId, left.filter((w) => w !== onReady))
      resolve(null)
    }, waitMs)
    const onReady = (r: WidgetConsoleRunner) => {
      clearTimeout(timer)
      resolve(r)
    }
    list.push(onReady)
    waiters.set(widgetId, list)
  })
}

/**
 * The source handed to the REPL: the model's code as an async function body (so
 * `return` and top-level await work), its value passed back as-is — except a
 * `{ plot }` object, which is serialized behind CONSOLE_PLOT_MARKER so the inspector's
 * pretty-print cannot mangle it.
 */
export function wrapRunJsSource(code: string): string {
  const body = code.length > RUN_JS_CODE_MAX_CHARS ? code.slice(0, RUN_JS_CODE_MAX_CHARS) : code
  return (
    `const __nxv = await (async () => {\n${body}\n})();\n` +
    `return (__nxv && typeof __nxv === 'object' && 'plot' in __nxv) ? ${JSON.stringify(CONSOLE_PLOT_MARKER)} + JSON.stringify(__nxv) : __nxv`
  )
}

/** Recover a `{ plot }` the code returned from the inspector's rendering of the marker string. */
export function plotFromConsoleValue(value: string): PlotSpec | null {
  const i = value.indexOf(CONSOLE_PLOT_MARKER)
  if (i < 0) return null
  let raw = value.slice(i + CONSOLE_PLOT_MARKER.length)
  // The inspector quotes strings; unescape when it did.
  const quoted = value[i - 1]
  if (quoted === '"' || quoted === "'") {
    const end = raw.lastIndexOf(quoted)
    if (end > 0) raw = raw.slice(0, end)
    if (quoted === '"') {
      try {
        raw = JSON.parse(`"${raw}"`) as string
      } catch {
        /* keep as-is */
      }
    }
  }
  try {
    const parsed = JSON.parse(raw) as { plot?: unknown }
    return parsed && typeof parsed === 'object' ? parsePlotSpec(parsed.plot) : null
  } catch {
    return null
  }
}

/** Run a run_js call in this widget's console. Never throws: failures are an error RESULT.
 *  Calls for one widget run one after another (see `chains`). */
export function runWidgetConsole(
  widgetId: string,
  input: Record<string, unknown>,
  opts: { waitMs?: number } = {}
): Promise<{ text: string; outcome: ReplEvalOutcome }> {
  const prev = chains.get(widgetId) ?? Promise.resolve()
  const run = prev.then(() => runOnce(widgetId, input, opts))
  const tail = run.catch(() => {})
  chains.set(widgetId, tail)
  void tail.then(() => { if (chains.get(widgetId) === tail) chains.delete(widgetId) })
  return run
}

async function runOnce(
  widgetId: string,
  input: Record<string, unknown>,
  opts: { waitMs?: number }
): Promise<{ text: string; outcome: ReplEvalOutcome }> {
  const code = typeof input.code === 'string' ? input.code : ''
  if (!code.trim()) {
    const outcome: ReplEvalOutcome = { ok: false, value: 'run_js needs `code` — the body of an async function.' }
    return { text: formatEvalResult(outcome), outcome }
  }
  const runner = await awaitRunner(widgetId, opts.waitMs ?? CONSOLE_WAIT_MS)
  if (!runner) {
    const outcome: ReplEvalOutcome = { ok: false, value: NO_CONSOLE_RESULT.replace(/^error: /, '') }
    return { text: NO_CONSOLE_RESULT, outcome }
  }
  const logs: string[] = []
  captures.set(widgetId, logs)
  let res: WidgetEvalResult
  try {
    res = await runner.run(wrapRunJsSource(code))
  } catch (e) {
    res = { ok: false, kind: 'error', value: e instanceof Error ? e.message : String(e) }
  } finally {
    if (captures.get(widgetId) === logs) captures.delete(widgetId)
  }
  const plot = res.ok ? plotFromConsoleValue(res.value) : null
  const outcome: ReplEvalOutcome = {
    ok: res.ok,
    value: plot ? '{ plot }' : res.value,
    kind: res.kind,
    logs: logs.length ? logs.slice() : undefined,
    plot
  }
  return { text: formatEvalResult(outcome), outcome }
}

/**
 * Answer a run_js call the SERVER-side loop parked for this tab (it arrived on the wire
 * as a `browser-tool` record, or on the job row through the build mirror — possibly
 * both). First answer wins server-side; this tab answers each call once.
 */
export async function answerBrowserTool(
  widgetId: string,
  ask: BrowserToolAsk,
  opts: { onPlot?: (spec: PlotSpec) => void; post?: (jobId: string, body: { toolUseId: string; result: string }) => Promise<unknown> } = {}
): Promise<boolean> {
  const key = `${ask.jobId}:${ask.toolUseId}`
  if (answered.has(key)) return false
  answered.add(key)
  if (answered.size > 200) answered.delete(answered.values().next().value as string)
  let text: string
  if (ask.name === 'check_draft') text = encodeFindings(await checkDraft(widgetId))
  else {
    const run = await runWidgetConsole(widgetId, ask.input)
    text = run.text
    if (run.outcome.plot) opts.onPlot?.(run.outcome.plot)
  }
  const post =
    opts.post ??
    ((jobId: string, body: { toolUseId: string; result: string }) =>
      $fetch<unknown>(`/api/widgets/jobs/${jobId}/tool-result`, { method: 'POST', body }))
  try {
    await post(ask.jobId, { toolUseId: ask.toolUseId, result: text })
  } catch {
    // The loop times out into an error result the model can read; nothing to surface here.
    return false
  }
  return true
}

/** Test hook. */
export function __resetWidgetConsoles(): void {
  runners.clear()
  waiters.clear()
  captures.clear()
  answered.clear()
  chains.clear()
}
