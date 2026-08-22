// Turning a public data feed into CANDLES, so a bot can watch something that is not a
// market.
//
// A bot's processor catalog (threshold / change / crossover / rsi / volume-spike / digest)
// is written against `Candle[]` — that is the only shape the Tier-1 runtime moves, and it
// cannot be widened without an eval-capable runtime the Cloudflare Workers deploy does not
// have (see ~/bots/contract). For a long time that read as "bots only work on markets",
// which is why every starter template was a crypto pair.
//
// It was never actually true. A candle is just a bucketed scalar over time, and plenty of
// public data is exactly that: a daily FX fixing, an hourly temperature, a day's pageviews,
// the magnitudes of the earthquakes in an hour. Mapping those onto OHLC lets every existing
// processor work on them unchanged — "alert me when EUR/USD drops 2% in a week" is the same
// `change` processor as "alert me when BTC drops 5% in an hour".
//
// Two mappings, and which one a venue gets is a statement about its data:
//
//   flatCandles  — the feed publishes ONE number per period (an ECB fixing, a day's
//                  pageviews). open = high = low = close. Pretending to a spread the source
//                  never measured would put invented numbers in front of a user, and `high`
//                  is a field processors read.
//
//   bucketCandles — the feed publishes many observations per period (hourly temperatures
//                  rolled to a day, individual earthquakes rolled to an hour). Then high and
//                  low are REAL — the day's max and min temperature, the hour's largest
//                  quake — and `volume` is the observation count, which is what makes
//                  volume-spike mean "unusually many events".

import type { Candle } from '~/connections/contract'

/** One observation on a series: a timestamp and the number measured at it. */
export interface SeriesPoint {
  /** Unix milliseconds. */
  time: number
  value: number
}

const MINUTE = 60_000
const INTERVAL_MS: Record<string, number> = {
  '1m': MINUTE,
  '5m': 5 * MINUTE,
  '15m': 15 * MINUTE,
  '30m': 30 * MINUTE,
  '1h': 60 * MINUTE,
  '4h': 240 * MINUTE,
  '1d': 1440 * MINUTE,
  '1w': 7 * 1440 * MINUTE
}

/** Milliseconds in an interval token, or null when it isn't one we bucket by. */
export function intervalToMs(interval?: string): number | null {
  if (!interval) return null
  return INTERVAL_MS[interval] ?? null
}

/** Keep a request bounded. Callers pass user/AI-supplied limits straight through, and an
 *  unbounded one turns a per-minute bot tick into a large repeated download. */
export function boundedLimit(limit: number | undefined, fallback: number, max: number): number {
  const n = Number(limit)
  if (!Number.isFinite(n) || n <= 0) return Math.min(fallback, max)
  return Math.min(Math.floor(n), max)
}

/**
 * One observation per period: open = high = low = close.
 *
 * Sorted ascending and de-duplicated by timestamp — every processor that walks a lookback
 * window assumes chronological order, and a feed that repeats a timestamp (a revised
 * fixing, an overlapping page of results) would otherwise show up as a phantom flat bar.
 */
export function flatCandles(points: readonly SeriesPoint[], volume?: (p: SeriesPoint) => number): Candle[] {
  const byTime = new Map<number, SeriesPoint>()
  for (const p of points) {
    if (!Number.isFinite(p.time) || !Number.isFinite(p.value)) continue
    byTime.set(p.time, p)
  }
  return [...byTime.values()]
    .sort((a, b) => a.time - b.time)
    .map((p) => ({
      time: p.time,
      open: p.value,
      high: p.value,
      low: p.value,
      close: p.value,
      ...(volume ? { volume: volume(p) } : {})
    }))
}

/**
 * Many observations per period, rolled into real OHLC buckets.
 *
 * `volume` is the NUMBER OF OBSERVATIONS in the bucket, not a traded size — for an event
 * feed that is the more useful quantity by far (an hour with 40 earthquakes instead of the
 * usual 3), and it is what lets the volume-spike processor be pointed at event data.
 *
 * Empty buckets are omitted rather than carried forward. A synthesized bar would claim the
 * source reported something during an interval when it reported nothing, and for event
 * feeds "nothing happened" is a real and frequent answer.
 */
export function bucketCandles(points: readonly SeriesPoint[], bucketMs: number): Candle[] {
  if (!(bucketMs > 0)) return flatCandles(points)
  const buckets = new Map<number, { o: number; h: number; l: number; c: number; n: number }>()
  const ordered = [...points]
    .filter((p) => Number.isFinite(p.time) && Number.isFinite(p.value))
    .sort((a, b) => a.time - b.time)
  for (const p of ordered) {
    const key = Math.floor(p.time / bucketMs) * bucketMs
    const b = buckets.get(key)
    if (!b) buckets.set(key, { o: p.value, h: p.value, l: p.value, c: p.value, n: 1 })
    else {
      b.h = Math.max(b.h, p.value)
      b.l = Math.min(b.l, p.value)
      b.c = p.value
      b.n += 1
    }
  }
  return [...buckets.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([time, b]) => ({ time, open: b.o, high: b.h, low: b.l, close: b.c, volume: b.n }))
}

/** The last `n` candles — history is requested newest-relevant but processors read
 *  chronologically, so trimming happens at the OLD end. */
export function tail(candles: Candle[], n: number): Candle[] {
  return n > 0 && candles.length > n ? candles.slice(candles.length - n) : candles
}

/** `YYYY-MM-DD` for a date `daysAgo` before now, in UTC — the form every one of these
 *  public APIs takes for a date range. */
export function isoDay(daysAgo = 0): string {
  return new Date(Date.now() - daysAgo * 86_400_000).toISOString().slice(0, 10)
}

/** Statuses worth trying again: the upstream is momentarily unwilling, not wrong. A 404 or
 *  a 400 means the SYMBOL is wrong and retrying would only delay telling the user so. */
const TRANSIENT = new Set([408, 425, 429, 500, 502, 503, 504])

/**
 * A GET returning JSON, with a deadline and a bounded retry.
 *
 * ── WHY THE RETRY IS NOT OPTIONAL HERE ──
 * These are free, un-SLA'd public endpoints, and they hiccup: Open-Meteo answers 503 under
 * load perhaps once in a few dozen calls (observed, then confirmed transient — the same URL
 * succeeded 8/8 immediately after). A bot ticking every 5 minutes meets that regularly, and
 * the resilience layer counts consecutive failures toward AUTO-PAUSE at ten (see
 * ~/bots/health). Without this, a run of upstream hiccups would quietly switch off a bot
 * that was never misconfigured — and the user would find it paused with "10 failed runs"
 * against an endpoint that works when they check it by hand.
 *
 * Bounded deliberately: two extra attempts with a short backoff, so the worst case stays
 * far inside the runtime's FETCH_TIMEOUT_MS (20s) budget and a genuinely dead upstream
 * still fails the run promptly rather than eating the sweep's time.
 *
 * The User-Agent is a courtesy several of these services ask for by name.
 */
export async function getJson<T>(url: string, timeoutMs = 6_000, attempts = 3): Promise<T> {
  let lastError: Error | null = null
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (attempt > 0) await new Promise((r) => setTimeout(r, 300 * attempt))
    try {
      const res = await fetch(url, {
        headers: { accept: 'application/json', 'user-agent': 'nexow-bot/1.0 (+https://nexow.ai)' },
        signal: AbortSignal.timeout(timeoutMs)
      })
      if (res.ok) return (await res.json()) as T
      const err = new Error(`${new URL(url).hostname} returned HTTP ${res.status}`)
      // A permanent rejection is the answer; surface it now so the message names the real
      // problem (a bad symbol) instead of arriving three attempts later.
      if (!TRANSIENT.has(res.status)) throw err
      lastError = err
    } catch (e) {
      const err = e instanceof Error ? e : new Error(String(e))
      // A non-transient HTTP error thrown above must not be swallowed into another retry.
      if (/returned HTTP/.test(err.message) && !/HTTP (408|425|429|5\d\d)/.test(err.message)) throw err
      lastError = err
    }
  }
  throw lastError ?? new Error(`${new URL(url).hostname} did not respond`)
}
