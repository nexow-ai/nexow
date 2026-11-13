// The Stats tab's activity model (app/widgets/stats/activity.ts): ranges, folding the series
// RPC's rows onto buckets, the private-key spend merge, and the totals the tiles read.
import { describe, it, expect } from 'vitest'
import {
  API_SERIES,
  BACKEND_SERIES,
  NETWORK_SERIES,
  SPEND_SERIES,
  STATS_RANGE_CONFIG,
  activityTotals,
  bucketBounds,
  chartHasData,
  eventTokens,
  gridFromRows,
  mergePrivateUsage,
  privateUsageEvent,
  privateUsageFor,
  seriesCells,
  seriesValues,
  windowSinceFor
} from '~/widgets/stats/activity'
import { sumSeries } from '~/widgets/stats/chartMath'
import { activityScope, vmActivityScope, type WidgetActivityBucketRow } from '~/widgets/stats/activityKinds'
import type { UsageEvent } from '~/account/usageDb'

const MIN = 60_000
const since = 1_700_000_000_000 - (1_700_000_000_000 % MIN) // a minute boundary

function row(over: Partial<WidgetActivityBucketRow> & { at: number }): WidgetActivityBucketRow {
  const { at, ...rest } = over
  return { bucket: new Date(at).toISOString(), category: 'ai', kind: 'build', n: 1, errors: 0, tokens: 0, credits: 0, ms_sum: 0, ms_max: 0, ...rest }
}

function usage(over: Partial<UsageEvent>): UsageEvent {
  return {
    id: 'u1', time: since, kind: 'widget', mode: 'private', model: 'claude-sonnet-5-5', label: 'make a chart', widgetId: 'w1',
    usage: { inputTokens: 100, outputTokens: 50, cacheReadTokens: 0, cacheWriteTokens: 0 },
    ...over
  }
}

describe('ranges', () => {
  it('every range is a whole number of the grain the series RPC reads', () => {
    for (const [range, { bucketMs }] of Object.entries(STATS_RANGE_CONFIG)) {
      const grain = range === '30d' || range === '6mo' ? 3_600_000 : MIN
      expect(bucketMs % grain, range).toBe(0)
    }
  })

  it('aligns the window to the epoch and ends at the current bucket', () => {
    const now = since + 30 * MIN + 12_345
    const s = windowSinceFor('1h', now)
    expect(s % MIN).toBe(0)
    expect(s + 60 * MIN).toBeGreaterThan(now)
    expect(s + 59 * MIN).toBeLessThanOrEqual(now)
    expect(bucketBounds('1h', s, 2)).toEqual({ from: s + 2 * MIN, to: s + 3 * MIN })
  })
})

describe('the grid', () => {
  it('folds rows onto bucket indexes and drops rows outside the window', () => {
    const grid = gridFromRows([
      row({ at: since, credits: 10, tokens: 1000 }),
      row({ at: since + 2 * MIN, credits: 5, n: 2, errors: 1 }),
      row({ at: since - MIN, credits: 999 }), // before the window
      row({ at: since + 60 * MIN, credits: 999 }) // after it
    ], since, MIN, 60)
    const build = seriesCells(grid, SPEND_SERIES[0]!, 60)
    expect(seriesValues(build, 'credits').slice(0, 3)).toEqual([10, 0, 5])
    expect(build[2]).toMatchObject({ n: 2, errors: 1 })
    expect(activityTotals(grid)).toMatchObject({ credits: 15, tokens: 1000, aiCalls: 3 })
  })

  it('splits AI spend by who spent it: builder, backend ctx.ai, cloud agents', () => {
    const grid = gridFromRows([
      row({ at: since, kind: 'build', credits: 1 }),
      row({ at: since, kind: 'build-slice', credits: 2 }),
      row({ at: since, kind: 'title', credits: 4 }),
      row({ at: since, kind: 'backend-chat', credits: 8 }),
      row({ at: since, kind: 'backend-agent', credits: 16 })
    ], since, MIN, 60)
    const [build, backendAi, agents] = SPEND_SERIES.map((d) => seriesValues(seriesCells(grid, d, 60), d.measure)[0])
    expect([build, backendAi, agents]).toEqual([7, 8, 16])
  })

  it('counts backend invocations by trigger and API requests with their errors', () => {
    const grid = gridFromRows([
      row({ at: since, category: 'backend', kind: 'job', n: 3, errors: 1, ms_sum: 300 }),
      row({ at: since, category: 'backend', kind: 'call', n: 2 }),
      row({ at: since, category: 'api', kind: 'endpoint', n: 10, errors: 2, ms_sum: 500 }),
      row({ at: since, category: 'api', kind: 'app-route', n: 5, ms_sum: 250 })
    ], since, MIN, 60)
    const backend = Object.fromEntries(BACKEND_SERIES.map((d) => [d.key, seriesValues(seriesCells(grid, d, 60), d.measure)[0]]))
    expect(backend).toEqual({ jobs: 3, calls: 2, events: 0, tools: 0 })
    const api = Object.fromEntries(API_SERIES.map((d) => [d.key, seriesValues(seriesCells(grid, d, 60), d.measure)[0]]))
    expect(api).toEqual({ requests: 15, apiErrors: 2 })
    expect(activityTotals(grid)).toMatchObject({ backend: 5, backendErrors: 1, api: 15, apiErrors: 2, apiAvgMs: 50 })
    expect(chartHasData(grid, BACKEND_SERIES)).toBe(true)
    expect(chartHasData(gridFromRows([], since, MIN, 60), API_SERIES)).toBe(false)
  })
})

describe('spend with the user\'s own key', () => {
  it('keeps only this widget\'s private builder spend: platform spend is already on the server', () => {
    const events = [
      usage({ id: 'a' }),
      usage({ id: 'b', mode: 'platform' }),
      usage({ id: 'c', widgetId: 'other' }),
      usage({ id: 'd', kind: 'link' }),
      usage({ id: 'e', kind: 'title' })
    ]
    expect(privateUsageFor(events, 'w1').map((e) => e.id)).toEqual(['a', 'e'])
  })

  it('adds tokens and never credits', () => {
    const grid = mergePrivateUsage(new Map(), [usage({}), usage({ id: 'x', kind: 'title', time: since + MIN })], since, MIN, 60)
    const totals = activityTotals(grid)
    expect(totals.tokens).toBe(300)
    expect(totals.credits).toBe(0)
    expect(seriesValues(seriesCells(grid, SPEND_SERIES[0]!, 60), 'n').slice(0, 2)).toEqual([1, 1])
  })

  it('lists as an event of its own, marked as paid with the user\'s key', () => {
    const e = privateUsageEvent(usage({}), 'w1')
    expect(e).toMatchObject({ id: 'local:u1', category: 'ai', kind: 'build', mode: 'private', credits: 0, summary: 'make a chart' })
    expect(eventTokens(e)).toBe(150)
  })
})

describe('helpers', () => {
  it('sumSeries sums each bucket and reads an empty one as 0', () => {
    expect(sumSeries([{ t: since, v: 2 }, { t: since + 1, v: 3 }, { t: since + 2 * MIN, v: null }], since, MIN, 3)).toEqual([5, 0, 0])
  })

  it('files under the lineage first, else the widget', () => {
    expect(activityScope('lin', 'w')).toBe('lin')
    expect(activityScope(null, 'w')).toBe('w:w')
    expect(activityScope(undefined, undefined)).toBeNull()
  })
})

describe('a PC widget and the widget\'s own data calls', () => {
  it('adds a PC\'s machine time to the spend chart and the credits tile', () => {
    const grid = gridFromRows([
      row({ at: since, kind: 'build', credits: 10 }),
      row({ at: since, category: 'compute', kind: 'vm-run', credits: 37 }),
      row({ at: since + MIN, category: 'compute', kind: 'vm-storage', credits: 3 })
    ], since, MIN, 60)
    const pc = SPEND_SERIES.find((d) => d.key === 'pc')!
    expect(seriesValues(seriesCells(grid, pc, 60), pc.measure).slice(0, 2)).toEqual([37, 3])
    expect(activityTotals(grid)).toMatchObject({ credits: 50, computeCredits: 40 })
  })

  it('counts data calls, http calls and stream ticks, with their failures', () => {
    const grid = gridFromRows([
      row({ at: since, category: 'network', kind: 'data', n: 4, errors: 1, ms_sum: 400 }),
      row({ at: since, category: 'network', kind: 'http', n: 2 }),
      row({ at: since, category: 'network', kind: 'stream', n: 60, errors: 2 })
    ], since, MIN, 60)
    const values = Object.fromEntries(NETWORK_SERIES.map((d) => [d.key, seriesValues(seriesCells(grid, d, 60), d.measure)[0]]))
    expect(values).toEqual({ dataCalls: 4, httpCalls: 2, streamTicks: 60 })
    expect(activityTotals(grid)).toMatchObject({ network: 66, networkErrors: 3 })
    expect(chartHasData(grid, NETWORK_SERIES)).toBe(true)
  })

  it('files a PC under its vm key', () => {
    expect(vmActivityScope('abc')).toBe('vm:abc')
  })
})
