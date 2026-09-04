// @vitest-environment node
import { describe, it, expect } from 'vitest'
import type { WidgetStatsSample } from '~/widgets/stats/types'
import {
  listWidgetLocations,
  widgetPerfRows,
  groupByScreen,
  groupByWorkspace,
  inventoryCounts,
  mergeConnectorInventory,
  FRESH_MS
} from '~/monitor/breakdown'
import type { ConnectorRow } from '~/monitor/connectorStats'

const workspaces = [
  {
    id: 'ws1',
    name: 'Trading',
    dashboards: [
      {
        id: 's1',
        name: 'BTC',
        widgets: [
          { id: 'w1', title: 'Chart' },
          { id: 'w2', title: 'Book', hidden: true }
        ]
      },
      {
        id: 's2',
        name: 'Notes',
        widgets: [{ id: 'w3', title: 'Pad', tiled: true }]
      }
    ]
  },
  {
    id: 'ws2',
    name: 'Research',
    dashboards: [{ id: 's3', name: 'Empty', widgets: [] }]
  }
]

function sample(over: Partial<WidgetStatsSample> = {}): WidgetStatsSample {
  return {
    at: 10_000,
    winMs: 1000,
    cpuPct: 12,
    fps: 60,
    frameAvgMs: 8,
    frameMaxMs: 16,
    loopLagMs: 2,
    heapBytes: null,
    domNodes: 40,
    stateBytes: 128,
    netReqs: 3,
    netInBytes: 1500,
    netOutBytes: 200,
    netLatMs: 45,
    resCount: 1,
    paused: false,
    ...over
  }
}

describe('listWidgetLocations', () => {
  it('walks workspaces × screens × widgets and skips duplicate ids', () => {
    const locs = listWidgetLocations(workspaces)
    expect(locs.map((l) => l.widgetId)).toEqual(['w1', 'w2', 'w3'])
    expect(locs[0]).toMatchObject({ title: 'Chart', screenName: 'BTC', workspaceName: 'Trading' })
    expect(locs[1]!.hidden).toBe(true)
    expect(locs[2]!.tiled).toBe(true)
  })
})

describe('widgetPerfRows', () => {
  const locs = listWidgetLocations(workspaces)
  const latest: Record<string, WidgetStatsSample> = {
    w1: sample(),
    w2: sample({ at: 10_000 - FRESH_MS - 1, cpuPct: 40, paused: false })
  }

  it('marks fresh probes running, stale ones parked, and missing ones idle', () => {
    const rows = widgetPerfRows(locs, (id) => latest[id] ?? null, () => [], 10_000)
    const byId = Object.fromEntries(rows.map((r) => [r.id, r]))
    expect(byId.w1!.state).toBe('running')
    expect(byId.w1!.cpuPct).toBe(12)
    expect(byId.w1!.netRate).toBeCloseTo(1700)
    expect(byId.w2!.state).toBe('parked')
    expect(byId.w2!.cpuPct).toBe(0)
    expect(byId.w3!.state).toBe('idle')
  })

  it('sorts running first, then by CPU', () => {
    const rows = widgetPerfRows(locs, (id) => latest[id] ?? null, () => [], 10_000)
    expect(rows.map((r) => r.id)).toEqual(['w1', 'w2', 'w3'])
  })

  it('derives p95 latency from the live ring', () => {
    const ring = [sample({ netLatMs: 10 }), sample({ netLatMs: 20 }), sample({ netLatMs: 80 })]
    const rows = widgetPerfRows(locs, (id) => (id === 'w1' ? sample() : null), (id) => (id === 'w1' ? ring : []), 10_000)
    expect(rows[0]!.latP95).toBeCloseTo(74)
  })
})

describe('groupByScreen / groupByWorkspace / inventory', () => {
  it('sums running widgets per screen and workspace', () => {
    const locs = listWidgetLocations(workspaces)
    const latest = { w1: sample({ cpuPct: 10 }), w3: sample({ cpuPct: 5 }) }
    const rows = widgetPerfRows(locs, (id) => latest[id as keyof typeof latest] ?? null, () => [], 10_000)
    const screens = groupByScreen(rows, workspaces)
    const btc = screens.find((s) => s.title === 'BTC')!
    expect(btc.widgetCount).toBe(2)
    expect(btc.running).toBe(1)
    expect(btc.cpuPct).toBe(10)
    expect(screens.find((s) => s.title === 'Empty')!.widgetCount).toBe(0)

    const spaces = groupByWorkspace(rows, workspaces)
    expect(spaces.find((s) => s.title === 'Trading')!.running).toBe(2)
    expect(spaces.find((s) => s.title === 'Research')!.widgetCount).toBe(0)

    const inv = inventoryCounts(workspaces, rows)
    expect(inv).toMatchObject({ workspaces: 2, screens: 3, widgets: 3, hidden: 1, tiled: 1, running: 2 })
  })
})

describe('mergeConnectorInventory', () => {
  const live: ConnectorRow[] = [{
    venueId: 'binance',
    reqs: 4, ok: 4, fail: 0, ticks: 0, tickFail: 0, errorRatePct: 0,
    latAvg: 20, latP50: 18, latP95: 30,
    inBytes: 400, outBytes: 40, tickBytes: 0, lastAt: 1,
    widgetIds: ['w1'], methods: ['history']
  }]

  it('keeps live rows and appends idle saved / used venues', () => {
    const rows = mergeConnectorInventory(
      live,
      [
        { id: 'c1', venueId: 'binance', label: 'Binance live', status: 'active' },
        { id: 'c2', venueId: 'oanda', label: 'OANDA demo', status: 'unverified' }
      ],
      ['kraken'],
      (id) => id.toUpperCase()
    )
    expect(rows.map((r) => r.venueId)).toEqual(['binance', 'oanda', 'kraken'])
    expect(rows[0]!.idle).toBe(false)
    expect(rows[0]!.label).toBe('Binance live')
    expect(rows[1]!.idle).toBe(true)
    expect(rows[1]!.status).toBe('unverified')
    expect(rows[2]!.label).toBe('KRAKEN')
  })
})
