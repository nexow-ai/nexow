// Demo market data that travels WITH a published widget, so a community reader
// without the author's connectors still sees the widget alive instead of a
// "Connect OANDA" dead end (or worse, a blank tile).
//
// PRIVACY BOUNDARY — read before extending. Only ctx.data.history() responses
// are ever recorded: OHLCV candles for a public market symbol, the same numbers
// any visitor with the same venue would receive. Nothing here may record
// account balances, positions, database query results, vector payloads, social
// feeds or store contents — those are the VIEWER'S data, and a publish must
// never carry them. The record hook lives in exactly one place (the bridge's
// 'history' handler); adding a second call site is a privacy decision, not a
// refactor.
//
// Recording is keyed by CODE HASH, not widget id: the library entry being
// published and the dashboard copy that actually ran are different records
// holding the same code, and the hash is what they share. A hash collision at
// worst replays the wrong market candles into a preview — harmless.

import { hash } from '~/widgets/sandbox'

/** One replayable candle. Numeric-only by construction — see sanitizeCandle. */
export interface DemoCandle {
  time: number
  open: number
  high: number
  low: number
  close: number
  volume?: number
}

/** The artifact payload: history responses keyed by `provider|symbol|interval`. */
export interface WidgetDemoData {
  history: Record<string, DemoCandle[]>
}

/** Candles kept per key — enough for a chart to look real, small enough to ride
 *  a feed payload. The LAST N are kept (the recent past is what a chart shows). */
const MAX_CANDLES_PER_KEY = 60
/** Distinct (provider,symbol,interval) series per widget. */
const MAX_KEYS = 4
/** Reader-side hard bounds — a hand-crafted artifact must not smuggle a payload
 *  bigger than anything we would record. */
const READ_MAX_KEYS = 6
const READ_MAX_CANDLES = 200

export function demoKey(params: { provider?: string; symbol?: string; interval?: string }): string {
  return `${params.provider ?? ''}|${params.symbol ?? ''}|${params.interval ?? ''}`
}

function sanitizeCandle(value: unknown): DemoCandle | null {
  if (!value || typeof value !== 'object') return null
  const c = value as Record<string, unknown>
  const nums = [c.time, c.open, c.high, c.low, c.close]
  if (!nums.every((n) => typeof n === 'number' && Number.isFinite(n))) return null
  return {
    time: c.time as number,
    open: c.open as number,
    high: c.high as number,
    low: c.low as number,
    close: c.close as number,
    ...(typeof c.volume === 'number' && Number.isFinite(c.volume) ? { volume: c.volume } : {})
  }
}

// ---------------------------------------------------------------------------
// Author-side recording (in-memory, per session). If the widget wasn't run
// before publishing, there is simply no demo — the publish works as before.
// ---------------------------------------------------------------------------

const _recorded = new Map<string, Map<string, DemoCandle[]>>()

/** Record a history() response for the widget code that asked for it. */
export function recordDemoHistory(
  code: string,
  params: { provider?: string; symbol?: string; interval?: string },
  candles: unknown
): void {
  if (!Array.isArray(candles) || !candles.length) return
  const clean = candles.map(sanitizeCandle).filter((c): c is DemoCandle => !!c)
  if (!clean.length) return
  const codeKey = hash(code)
  let byKey = _recorded.get(codeKey)
  if (!byKey) {
    byKey = new Map()
    _recorded.set(codeKey, byKey)
  }
  const key = demoKey(params)
  // Newest-wins key budget: re-insert so a widget cycling many series keeps its
  // most recent ones.
  byKey.delete(key)
  if (byKey.size >= MAX_KEYS) {
    const oldest = byKey.keys().next().value
    if (oldest !== undefined) byKey.delete(oldest)
  }
  byKey.set(key, clean.slice(-MAX_CANDLES_PER_KEY))
}

/** The demo payload to attach when publishing this code, or null when the
 *  widget never ran (or never fetched market history) this session. */
export function demoDataForCode(code: string | null | undefined): WidgetDemoData | null {
  if (!code) return null
  const byKey = _recorded.get(hash(code))
  if (!byKey?.size) return null
  const history: Record<string, DemoCandle[]> = {}
  for (const [key, candles] of byKey) history[key] = candles
  return { history }
}

/** Test hook. */
export function __resetDemoRecordings(): void {
  _recorded.clear()
}

// ---------------------------------------------------------------------------
// Reader side.
// ---------------------------------------------------------------------------

/** Parse an artifact's `demo` payload into a bounded, numeric-only shape.
 *  Returns null rather than throwing — a malformed demo just means no demo. */
export function parseWidgetDemoData(value: unknown): WidgetDemoData | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const raw = (value as { history?: unknown }).history
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const history: Record<string, DemoCandle[]> = {}
  let keys = 0
  for (const [key, candles] of Object.entries(raw as Record<string, unknown>)) {
    if (keys >= READ_MAX_KEYS) break
    if (typeof key !== 'string' || key.length > 120 || !Array.isArray(candles)) continue
    const clean = candles.slice(0, READ_MAX_CANDLES).map(sanitizeCandle).filter((c): c is DemoCandle => !!c)
    if (!clean.length) continue
    history[key] = clean
    keys++
  }
  return keys ? { history } : null
}

/** Resolve the best demo series for a history request: exact key first, then the
 *  same provider+symbol at another interval, then any series (a lone-series demo
 *  should still animate a widget whose defaults drifted from the author's). */
export function demoHistoryFor(
  demo: WidgetDemoData | null | undefined,
  params: { provider?: string; symbol?: string; interval?: string }
): DemoCandle[] | null {
  if (!demo) return null
  const exact = demo.history[demoKey(params)]
  if (exact?.length) return exact
  const prefix = `${params.provider ?? ''}|${params.symbol ?? ''}|`
  for (const [key, candles] of Object.entries(demo.history)) {
    if (key.startsWith(prefix) && candles.length) return candles
  }
  const first = Object.values(demo.history).find((c) => c.length)
  return first ?? null
}
