// Phase-1 data source for the widget runtime: public Binance market data
// (CORS-friendly, no API key). This is the seam Phase 2 replaces with the
// connector layer that uses browser-stored provider keys.

import type { Candle, DataParams } from './widgetContract'
import { toCandle } from './num'

/** BTC/USDT, btc-usdt, etc. -> BTCUSDT */
function normalizeSymbol(symbol: string): string {
  return (symbol || 'BTCUSDT').replace(/[\/\-_\s]/g, '').toUpperCase()
}

function normalizeInterval(interval?: string): string {
  return interval && interval.trim() ? interval.trim() : '1h'
}

export async function fetchHistory(params: DataParams): Promise<Candle[]> {
  const symbol = normalizeSymbol(params.symbol)
  const interval = normalizeInterval(params.interval)
  const limit = Math.min(Math.max(params.limit ?? 300, 1), 1000)
  const url = `https://api.binance.com/api/v3/klines?symbol=${symbol}&interval=${interval}&limit=${limit}`
  const res = await fetch(url)
  if (!res.ok) throw new Error(`Market data error ${res.status} for ${symbol}`)
  const rows = (await res.json()) as unknown[][]
  // Drop any candle whose time/OHLC is non-finite rather than charting a NaN.
  return rows
    .map((r) =>
      toCandle({ time: Math.floor(Number(r[0]) / 1000), open: r[1], high: r[2], low: r[3], close: r[4], volume: r[5] })
    )
    .filter((c): c is Candle => c !== null)
}

/** Live candle stream over Binance websocket. Returns an unsubscribe fn.
 *
 *  Binance force-closes streams roughly every 24h and any network blip drops the
 *  socket; without reconnection the chart silently freezes. We reconnect on
 *  close/error with capped exponential backoff (reset on a successful open) and a
 *  `stopped` flag so teardown halts reconnection. */
export function subscribe(params: DataParams, cb: (candle: Candle) => void): () => void {
  const symbol = normalizeSymbol(params.symbol).toLowerCase()
  const interval = normalizeInterval(params.interval)
  const url = `wss://stream.binance.com:9443/ws/${symbol}@kline_${interval}`

  let ws: WebSocket | null = null
  let stopped = false
  let retries = 0
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null

  const scheduleReconnect = () => {
    if (stopped || reconnectTimer) return
    // 1s, 2s, 4s, … capped at 30s, with a little jitter to avoid a thundering
    // herd when many widgets reconnect at once.
    const delay = Math.min(30_000, 1000 * 2 ** retries) + Math.floor(Math.random() * 250)
    retries++
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null
      connect()
    }, delay)
  }

  const connect = () => {
    if (stopped) return
    ws = new WebSocket(url)
    ws.onopen = () => {
      retries = 0
    }
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data)
        const k = msg?.k
        if (!k) return
        const candle = toCandle({
          time: Math.floor(Number(k.t) / 1000),
          open: k.o,
          high: k.h,
          low: k.l,
          close: k.c,
          volume: k.v
        })
        if (candle) cb(candle)
      } catch {
        // ignore malformed frames
      }
    }
    ws.onclose = scheduleReconnect
    ws.onerror = () => {
      // Surface as a close so the single reconnect path handles it.
      try {
        ws?.close()
      } catch {
        // already closing
      }
    }
  }

  connect()

  return () => {
    stopped = true
    if (reconnectTimer) {
      clearTimeout(reconnectTimer)
      reconnectTimer = null
    }
    try {
      ws?.close()
    } catch {
      // already closed
    }
  }
}
