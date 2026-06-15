// Phase-1 data source for the widget runtime: public Binance market data
// (CORS-friendly, no API key). This is the seam Phase 2 replaces with the
// connector layer that uses browser-stored provider keys.

import type { Candle, DataParams } from './widgetContract'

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
  return rows.map((r) => ({
    time: Math.floor(Number(r[0]) / 1000),
    open: Number(r[1]),
    high: Number(r[2]),
    low: Number(r[3]),
    close: Number(r[4]),
    volume: Number(r[5])
  }))
}

/** Live candle stream over Binance websocket. Returns an unsubscribe fn. */
export function subscribe(params: DataParams, cb: (candle: Candle) => void): () => void {
  const symbol = normalizeSymbol(params.symbol).toLowerCase()
  const interval = normalizeInterval(params.interval)
  const ws = new WebSocket(`wss://stream.binance.com:9443/ws/${symbol}@kline_${interval}`)
  ws.onmessage = (ev) => {
    try {
      const msg = JSON.parse(ev.data)
      const k = msg?.k
      if (!k) return
      cb({
        time: Math.floor(Number(k.t) / 1000),
        open: Number(k.o),
        high: Number(k.h),
        low: Number(k.l),
        close: Number(k.c),
        volume: Number(k.v)
      })
    } catch {
      // ignore malformed frames
    }
  }
  return () => {
    try {
      ws.close()
    } catch {
      // already closed
    }
  }
}
