// The browser half of a widget's network activity (app/widgets/stats/networkReport.ts): calls
// are batched, stream ticks are folded per (widget, venue), privacy mode reports nothing, and a
// refusal backs off instead of piling up.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const mode = vi.hoisted(() => ({ cloud: true }))
vi.mock('~/sync/mode', () => ({ isCloudMode: () => mode.cloud }))

import {
  __peekNetworkReports,
  __resetNetworkReports,
  flushNetworkReports,
  reportNetworkCall,
  reportStreamTick
} from '~/widgets/stats/networkReport'

const call = (over: Partial<Parameters<typeof reportNetworkCall>[0]> = {}) => ({
  widgetId: 'w1', venue: 'binance', method: 'candles', ok: true, latMs: 42.4, inBytes: 2048, outBytes: 64, ...over
})

let fetchMock: ReturnType<typeof vi.fn>

beforeEach(() => {
  __resetNetworkReports()
  mode.cloud = true
  fetchMock = vi.fn(async () => ({ ok: true }))
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
  __resetNetworkReports()
  vi.unstubAllGlobals()
})

describe('network reports', () => {
  it('queues a data call and an http call with their kind', () => {
    reportNetworkCall(call())
    reportNetworkCall(call({ venue: 'api.example.com', method: 'http', ok: false, error: 'HTTP 502' }))
    const q = __peekNetworkReports()
    expect(q[0]).toMatchObject({ widgetId: 'w1', kind: 'data', venue: 'binance', method: 'candles', ok: true, latMs: 42 })
    expect(q[1]).toMatchObject({ kind: 'http', ok: false, error: 'HTTP 502' })
  })

  it('folds a stream\'s ticks into one row per widget and venue', () => {
    for (let i = 0; i < 15; i++) reportStreamTick('w1', 'binance', i !== 3, 100)
    reportStreamTick('w2', 'binance', true, 10)
    const streams = __peekNetworkReports().filter((e) => e.kind === 'stream')
    expect(streams).toHaveLength(2)
    expect(streams[0]).toMatchObject({ widgetId: 'w1', venue: 'binance', count: 15, failed: 1, inBytes: 1400, ok: true })
  })

  it('sends everything in one POST and empties the queue', async () => {
    reportNetworkCall(call())
    reportStreamTick('w1', 'binance', true, 100)
    await flushNetworkReports()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe('/api/widgets/activity/report')
    const body = JSON.parse((init as RequestInit).body as string)
    expect(body.events.map((e: { kind: string }) => e.kind)).toEqual(['data', 'stream'])
    expect(__peekNetworkReports()).toHaveLength(0)
  })

  it('reports nothing in privacy mode', async () => {
    mode.cloud = false
    reportNetworkCall(call())
    reportStreamTick('w1', 'binance', true, 1)
    expect(__peekNetworkReports()).toHaveLength(0)
    await flushNetworkReports()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('backs off after a refusal instead of piling reports up', async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 401 })
    reportNetworkCall(call())
    await flushNetworkReports()
    reportNetworkCall(call())
    expect(__peekNetworkReports()).toHaveLength(0)
  })
})
