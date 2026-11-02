// Session ring of ctx.data traffic for Settings → Performance's Connectors breakdown.
//
// The widget bridge records here as each data:response (and each live tick)
// crosses the host. No Vue, no persistence: this is a glance-at-it-now meter,
// the connector counterpart of appStats' sample ring. A user who never opens
// Monitor still pays the cheap push (a bounded array push), not observers.
//
// Venue ids are whatever the bridge resolved (binance, oanda, a hostname for
// ctx.data.http). Aggregation is windowed by the reader so a slow reopen of
// the panel still shows the last few minutes instead of a blank.

import { avg, percentile, sum } from './statsMath'

export interface ConnectorCall {
  at: number
  venueId: string
  widgetId: string
  method: string
  ok: boolean
  latMs: number | null
  inBytes: number
  outBytes: number
}

const CALL_CAP = 500
const TICK_KEY_CAP = 256

let calls: ConnectorCall[] = []

interface TickAcc {
  venueId: string
  widgetId: string
  ticks: number
  tickBytes: number
  tickFail: number
  lastAt: number
}
const ticks = new Map<string, TickAcc>()

function tickKey(venueId: string, widgetId: string): string {
  return `${venueId}\t${widgetId}`
}

/** Guess a venue id from a ctx.data payload when resolve() never ran (http,
 *  or a request that failed before the provider was known). */
export function venueIdFromDataParams(method: string, params: unknown): string {
  if (params && typeof params === 'object') {
    const p = params as Record<string, unknown>
    if (typeof p.provider === 'string' && p.provider.trim()) return p.provider.trim()
    if (method === 'http' && typeof p.url === 'string') {
      try {
        const host = new URL(p.url).hostname
        return host || 'http'
      }
      catch {
        return 'http'
      }
    }
  }
  return method === 'http' ? 'http' : 'unknown'
}

export function recordConnectorCall(call: ConnectorCall): void {
  if (!call.venueId) return
  calls.push(call)
  if (calls.length > CALL_CAP) calls.splice(0, calls.length - CALL_CAP)
}

export function recordConnectorTick(input: {
  venueId: string
  widgetId: string
  bytes: number
  ok: boolean
}): void {
  if (!input.venueId) return
  const k = tickKey(input.venueId, input.widgetId)
  let acc = ticks.get(k)
  if (!acc) {
    if (ticks.size >= TICK_KEY_CAP) {
      const oldest = ticks.keys().next().value
      if (oldest !== undefined) ticks.delete(oldest)
    }
    acc = { venueId: input.venueId, widgetId: input.widgetId, ticks: 0, tickBytes: 0, tickFail: 0, lastAt: 0 }
    ticks.set(k, acc)
  }
  acc.ticks++
  if (input.ok) acc.tickBytes += Math.max(0, input.bytes)
  else acc.tickFail++
  acc.lastAt = Date.now()
}

export function listConnectorCalls(): readonly ConnectorCall[] {
  return calls
}

export interface ConnectorRow {
  venueId: string
  reqs: number
  ok: number
  fail: number
  ticks: number
  tickFail: number
  errorRatePct: number
  latAvg: number | null
  latP50: number | null
  latP95: number | null
  inBytes: number
  outBytes: number
  tickBytes: number
  lastAt: number | null
  widgetIds: string[]
  methods: string[]
}

export function summarizeConnectors(now: number, windowMs: number): ConnectorRow[] {
  const since = now - windowMs
  const byVenue = new Map<string, ConnectorCall[]>()
  for (const c of calls) {
    if (c.at < since) continue
    const list = byVenue.get(c.venueId)
    if (list) list.push(c)
    else byVenue.set(c.venueId, [c])
  }
  for (const acc of ticks.values()) {
    if (acc.lastAt < since) continue
    if (!byVenue.has(acc.venueId)) byVenue.set(acc.venueId, [])
  }

  const rows: ConnectorRow[] = []
  for (const [venueId, list] of byVenue) {
    const lats = list.map((c) => c.latMs).filter((v): v is number => v !== null && Number.isFinite(v))
    const widgets = new Set<string>()
    const methods = new Set<string>()
    let ok = 0
    let lastAt: number | null = null
    for (const c of list) {
      if (c.ok) ok++
      widgets.add(c.widgetId)
      if (c.method) methods.add(c.method)
      if (lastAt === null || c.at > lastAt) lastAt = c.at
    }
    let tickCount = 0
    let tickBytes = 0
    let tickFail = 0
    for (const acc of ticks.values()) {
      if (acc.venueId !== venueId || acc.lastAt < since) continue
      tickCount += acc.ticks
      tickBytes += acc.tickBytes
      tickFail += acc.tickFail
      widgets.add(acc.widgetId)
      if (lastAt === null || acc.lastAt > lastAt) lastAt = acc.lastAt
    }
    const fail = list.length - ok
    const decided = list.length + tickFail
    rows.push({
      venueId,
      reqs: list.length,
      ok,
      fail,
      ticks: tickCount,
      tickFail,
      errorRatePct: decided > 0 ? (fail + tickFail) / decided * 100 : 0,
      latAvg: avg(lats),
      latP50: percentile(lats, 50),
      latP95: percentile(lats, 95),
      inBytes: sum(list.map((c) => c.inBytes)),
      outBytes: sum(list.map((c) => c.outBytes)),
      tickBytes,
      lastAt,
      widgetIds: [...widgets],
      methods: [...methods]
    })
  }
  rows.sort((a, b) => (b.reqs + b.ticks) - (a.reqs + a.ticks) || a.venueId.localeCompare(b.venueId))
  return rows
}

/** Test-only: wipe the ring so suites don't leak traffic into each other. */
export function resetConnectorStats(): void {
  calls = []
  ticks.clear()
}
