// The Stats tab's activity model: time ranges, which series each chart draws, and how the
// server's bucket rows (widget_activity_series, migration 0206) plus the AI spend recorded on
// this device with the user's own key become per-bucket arrays. Pure: no Vue, no DOM, no I/O.

import type { UsageEvent } from '~/account/usageDb'
import { totalTokens } from '~/codegen/usage'
import type { ActivityCategory, WidgetActivityBucketRow, WidgetActivityEvent } from './activityKinds'

// ---- ranges --------------------------------------------------------------------------

export type StatsRange = '1h' | '24h' | '7d' | '30d' | '6mo'

export const STATS_RANGES: readonly StatsRange[] = ['1h', '24h', '7d', '30d', '6mo']

/** Bucket size and count per range. Server rollups keep minutes for 8 days and hours for
 *  180, so every bucket here is a whole number of the grain the series RPC reads. */
export const STATS_RANGE_CONFIG: Record<StatsRange, { bucketMs: number; buckets: number }> = {
  '1h': { bucketMs: 60_000, buckets: 60 },
  '24h': { bucketMs: 20 * 60_000, buckets: 72 },
  '7d': { bucketMs: 2 * 3_600_000, buckets: 84 },
  '30d': { bucketMs: 6 * 3_600_000, buckets: 120 },
  '6mo': { bucketMs: 24 * 3_600_000, buckets: 180 }
}

/** Ranges the device-local runtime history (7-day IndexedDB rollups) can fill. */
export const RUNTIME_RANGES: ReadonlySet<StatsRange> = new Set(['1h', '24h', '7d'])

/** The first bucket's start: buckets align to the epoch, as the series RPC re-buckets. */
export function windowSinceFor(range: StatsRange, now: number): number {
  const { bucketMs, buckets } = STATS_RANGE_CONFIG[range]
  return (Math.floor(now / bucketMs) - (buckets - 1)) * bucketMs
}

/** [since, until) of one bucket. */
export function bucketBounds(range: StatsRange, since: number, index: number): { from: number; to: number } {
  const { bucketMs } = STATS_RANGE_CONFIG[range]
  const from = since + index * bucketMs
  return { from, to: from + bucketMs }
}

// ---- series --------------------------------------------------------------------------

export type ActivitySeriesKey =
  | 'build' | 'backendAi' | 'agents' | 'pc'
  | 'calls' | 'jobs' | 'events' | 'tools'
  | 'requests' | 'apiErrors'
  | 'dataCalls' | 'httpCalls' | 'streamTicks'

export interface ActivitySeriesDef {
  key: ActivitySeriesKey
  /** i18n key under widget.stats.activity.series. */
  labelKey: string
  /** Fixed, dataviz-validated hue (identity must survive a theme change). */
  color: string
  category: ActivityCategory
  /** The kinds this series sums. Empty = every kind of the category. */
  kinds: readonly string[]
  /** What the series plots per bucket. */
  measure: 'credits' | 'n' | 'errors'
}

export const BUILD_KINDS = ['build', 'build-slice', 'summarize', 'prewarm', 'title', 'auto-title', 'meta'] as const

/** Credits & tokens: what the widget cost, by who spent it — the PC series is a PC widget's
 *  machine time (category compute), the rest is AI. Order validated: blue, orange, violet, green. */
export const SPEND_SERIES: readonly ActivitySeriesDef[] = [
  { key: 'build', labelKey: 'build', color: '#2b7fff', category: 'ai', kinds: BUILD_KINDS, measure: 'credits' },
  { key: 'backendAi', labelKey: 'backendAi', color: '#e17100', category: 'ai', kinds: ['backend-chat'], measure: 'credits' },
  { key: 'agents', labelKey: 'agents', color: '#8e51ff', category: 'ai', kinds: ['backend-agent'], measure: 'credits' },
  { key: 'pc', labelKey: 'pc', color: '#00a63e', category: 'compute', kinds: [], measure: 'credits' }
]

/** Backend invocations, by trigger. */
// Hue ORDER is part of the validation (adjacent pairs are what a colour-blind reader must tell
// apart): green, blue, orange, violet passes on both surfaces; green next to orange does not.
export const BACKEND_SERIES: readonly ActivitySeriesDef[] = [
  { key: 'jobs', labelKey: 'jobs', color: '#00a63e', category: 'backend', kinds: ['job'], measure: 'n' },
  { key: 'calls', labelKey: 'calls', color: '#2b7fff', category: 'backend', kinds: ['call'], measure: 'n' },
  { key: 'events', labelKey: 'events', color: '#e17100', category: 'backend', kinds: ['event'], measure: 'n' },
  { key: 'tools', labelKey: 'tools', color: '#8e51ff', category: 'backend', kinds: ['tool'], measure: 'n' }
]

/** The widget's own data calls through the host (reported by the browser that ran them).
 *  Blue, orange, violet passes; blue next to violet does not. */
export const NETWORK_SERIES: readonly ActivitySeriesDef[] = [
  { key: 'dataCalls', labelKey: 'dataCalls', color: '#2b7fff', category: 'network', kinds: ['data'], measure: 'n' },
  { key: 'httpCalls', labelKey: 'httpCalls', color: '#e17100', category: 'network', kinds: ['http'], measure: 'n' },
  { key: 'streamTicks', labelKey: 'streamTicks', color: '#8e51ff', category: 'network', kinds: ['stream'], measure: 'n' }
]

/** Public URLs: every request, and the ones that failed or were refused. Blue + red (not
 *  green + red, which fails deutan separation); errors also wear a ring and a legend label. */
export const API_SERIES: readonly ActivitySeriesDef[] = [
  { key: 'requests', labelKey: 'requests', color: '#2b7fff', category: 'api', kinds: [], measure: 'n' },
  { key: 'apiErrors', labelKey: 'apiErrors', color: '#e7000b', category: 'api', kinds: [], measure: 'errors' }
]

/** One line of an ActivityChart. */
export interface ActivityChartSeries {
  key: string
  label: string
  color: string
  values: number[]
}

/** One row of an ActivityChart tooltip (no colour = a detail line, not a series). */
export interface ActivityTooltipRow {
  label: string
  value: string
  color?: string
}

// ---- buckets -------------------------------------------------------------------------

/** One bucket of one (category, kind), summed. */
export interface BucketCell {
  n: number
  errors: number
  tokens: number
  credits: number
  msSum: number
  msMax: number
}

const emptyCell = (): BucketCell => ({ n: 0, errors: 0, tokens: 0, credits: 0, msSum: 0, msMax: 0 })

/** `${category}:${kind}` → one cell per bucket. */
export type ActivityGrid = Map<string, BucketCell[]>

function cellsFor(grid: ActivityGrid, category: string, kind: string, buckets: number): BucketCell[] {
  const key = `${category}:${kind}`
  let cells = grid.get(key)
  if (!cells) {
    cells = Array.from({ length: buckets }, emptyCell)
    grid.set(key, cells)
  }
  return cells
}

/** Fold the series RPC's rows (already re-bucketed server-side) onto bucket indexes. */
export function gridFromRows(rows: readonly WidgetActivityBucketRow[], since: number, bucketMs: number, buckets: number): ActivityGrid {
  const grid: ActivityGrid = new Map()
  for (const r of rows) {
    const t = Date.parse(r.bucket)
    if (!Number.isFinite(t)) continue
    const i = Math.floor((t - since) / bucketMs)
    if (i < 0 || i >= buckets) continue
    const cell = cellsFor(grid, r.category, r.kind, buckets)[i]!
    cell.n += Number(r.n) || 0
    cell.errors += Number(r.errors) || 0
    cell.tokens += Number(r.tokens) || 0
    cell.credits += Number(r.credits) || 0
    cell.msSum += Number(r.ms_sum) || 0
    cell.msMax = Math.max(cell.msMax, Number(r.ms_max) || 0)
  }
  return grid
}

/** Usage kinds a widget's own builder spends with the user's key, and the activity kind each
 *  becomes. Platform usage is NOT merged: the server already counted it. */
const PRIVATE_KIND: Partial<Record<UsageEvent['kind'], string>> = { widget: 'build', title: 'title' }

/** The AI spend recorded on this device with the user's own key, for this widget. */
export function privateUsageFor(events: readonly UsageEvent[], widgetId: string): UsageEvent[] {
  return events.filter((e) => e.mode === 'private' && e.widgetId === widgetId && PRIVATE_KIND[e.kind] !== undefined)
}

/** Add private-key spend to the grid: tokens only, no credits (nothing was billed). */
export function mergePrivateUsage(grid: ActivityGrid, events: readonly UsageEvent[], since: number, bucketMs: number, buckets: number): ActivityGrid {
  for (const e of events) {
    const kind = PRIVATE_KIND[e.kind]
    if (!kind) continue
    const i = Math.floor((e.time - since) / bucketMs)
    if (i < 0 || i >= buckets) continue
    const cell = cellsFor(grid, 'ai', kind, buckets)[i]!
    cell.n += 1
    cell.tokens += totalTokens(e.usage)
  }
  return grid
}

/** The cells a series sums, per bucket. */
export function seriesCells(grid: ActivityGrid, def: ActivitySeriesDef, buckets: number): BucketCell[] {
  const out = Array.from({ length: buckets }, emptyCell)
  for (const [key, cells] of grid) {
    const [category, kind] = key.split(':') as [string, string]
    if (category !== def.category) continue
    if (def.kinds.length > 0 && !def.kinds.includes(kind)) continue
    cells.forEach((c, i) => {
      const o = out[i]!
      o.n += c.n
      o.errors += c.errors
      o.tokens += c.tokens
      o.credits += c.credits
      o.msSum += c.msSum
      o.msMax = Math.max(o.msMax, c.msMax)
    })
  }
  return out
}

/** The plotted value per bucket. */
export function seriesValues(cells: readonly BucketCell[], measure: ActivitySeriesDef['measure']): number[] {
  return cells.map((c) => (measure === 'credits' ? c.credits : measure === 'errors' ? c.errors : c.n))
}

/** Totals for the summary tiles. */
export interface ActivityTotals {
  credits: number
  tokens: number
  aiCalls: number
  backend: number
  backendErrors: number
  api: number
  apiErrors: number
  apiAvgMs: number | null
  network: number
  networkErrors: number
  /** Credits a PC widget's machine time cost (part of `credits`). */
  computeCredits: number
  lifecycle: number
}

export function activityTotals(grid: ActivityGrid): ActivityTotals {
  const t: ActivityTotals = {
    credits: 0, tokens: 0, aiCalls: 0, backend: 0, backendErrors: 0, api: 0, apiErrors: 0, apiAvgMs: null,
    network: 0, networkErrors: 0, computeCredits: 0, lifecycle: 0
  }
  let apiMs = 0
  for (const [key, cells] of grid) {
    const category = key.slice(0, key.indexOf(':'))
    for (const c of cells) {
      t.credits += c.credits
      t.tokens += c.tokens
      if (category === 'ai') t.aiCalls += c.n
      else if (category === 'backend') { t.backend += c.n; t.backendErrors += c.errors }
      else if (category === 'api') { t.api += c.n; t.apiErrors += c.errors; apiMs += c.msSum }
      else if (category === 'network') { t.network += c.n; t.networkErrors += c.errors }
      else if (category === 'compute') t.computeCredits += c.credits
      else if (category === 'lifecycle') t.lifecycle += c.n
    }
  }
  if (t.api > 0) t.apiAvgMs = apiMs / t.api
  return t
}

/** Does any series of a chart have an event in the window? */
export function chartHasData(grid: ActivityGrid, defs: readonly ActivitySeriesDef[]): boolean {
  for (const [key, cells] of grid) {
    const [category, kind] = key.split(':') as [string, string]
    if (!defs.some((d) => d.category === category && (d.kinds.length === 0 || d.kinds.includes(kind)))) continue
    if (cells.some((c) => c.n > 0)) return true
  }
  return false
}

// ---- events --------------------------------------------------------------------------

/** A private-key spend shown in the event list next to the server's rows. */
export function privateUsageEvent(e: UsageEvent, widgetId: string): WidgetActivityEvent {
  return {
    id: `local:${e.id}`,
    scope: `w:${widgetId}`,
    widget_id: widgetId,
    lineage_id: null,
    deployment_id: null,
    invocation_id: null,
    parent_invocation_id: null,
    category: 'ai',
    kind: PRIVATE_KIND[e.kind] ?? 'build',
    name: null,
    status: 'ok',
    http_status: null,
    duration_ms: null,
    wa_calls: null,
    model: e.model || null,
    tokens: e.usage,
    credits: 0,
    mode: 'private',
    caller_id: null,
    caller_username: null,
    caller_role: null,
    summary: e.label || null,
    details: null,
    created_at: new Date(e.time).toISOString()
  }
}

/** Total tokens of an event row (0 when it has none). */
export function eventTokens(e: Pick<WidgetActivityEvent, 'tokens'>): number {
  const u = e.tokens
  if (!u) return 0
  return (u.inputTokens ?? 0) + (u.outputTokens ?? 0) + (u.cacheReadTokens ?? 0) + (u.cacheWriteTokens ?? 0)
}
