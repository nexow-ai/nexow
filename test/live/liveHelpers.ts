// Shared plumbing for the LIVE-DATA verification suite (test/live/*).
//
// These tests hit the REAL public internet to prove that every keyless data
// connector's upstream endpoint (a) is alive, (b) returns data the adapter's
// mappers parse into sane values, and (c) — where the adapter calls the venue
// browser-direct — that the venue's CORS actually permits a browser read.
//
// The whole suite is gated behind NEXOW_LIVE=1 (see the describe.runIf in each
// file), so the normal hermetic run collects these files and skips every test.
// Run for real with:  NEXOW_LIVE=1 bunx vitest run test/live

import { expect } from 'vitest'
import type { Candle } from '~/connections/contract'

/** Master gate: live tests only run when explicitly asked for. */
export const LIVE = process.env.NEXOW_LIVE === '1'

/** The origin the app's dev server serves from — the same one used by
 *  docs/browser-direct-connectors.md's probe recipe. CORS checks send it and
 *  expect the venue to answer `*` or reflect it. */
export const ORIGIN = 'http://localhost:3000'

/** Identify ourselves politely (Wikimedia and friends ask for a real UA). */
export const UA = 'nexow-live-verification/0.1 (connector endpoint check; contact: dev@nexow.ai)'

/** Per-test network posture: generous timeout for slow venues, one retry for
 *  pure-network flake. Passed as the vitest options object per `it`.
 *
 *  The budget is deliberately far above any healthy response time. Several of
 *  these venues are volunteer-run or free-tier and COLD-START: Frankfurter has
 *  been measured at ~13s on the first hit and ~70ms warm. At a 15s timeout that
 *  reads as "the ECB rates connector is broken" when the venue is perfectly
 *  fine — a false alarm, which is the one failure mode this suite cannot afford
 *  if we want a red run to mean a connector genuinely stopped working. Retries
 *  do not rescue it either: the retry can land on another cold worker. */
export const NET = { timeout: 45_000, retry: 2 } as const

/**
 * Statuses that mean "THIS egress is refused", not "the connector changed".
 *
 * The suite runs on a GitHub-hosted runner, which is a US cloud IP, and several
 * venues refuse exactly that: Bybit answers 403 on both of its public REST hosts,
 * Binance answers 451 Unavailable For Legal Reasons. Neither says anything about
 * whether the adapter still parses what the venue serves — a user in a permitted
 * region gets a perfectly healthy connector — so a red run here would be a false
 * alarm, and a daily false alarm is how a suite like this stops being read.
 *
 * Kept deliberately narrow (403/451 only, never 5xx): a venue that is DOWN, or
 * that retired an endpoint, must still fail loudly. That is the whole job.
 */
export function isEgressRefused(status: number): boolean {
  return status === 403 || status === 451
}

/** The refused status inside a thrown error, or 0. For library transports (ccxt)
 *  there is no response object to read — the status only exists in the message. */
export function egressRefusedStatus(err: unknown): number {
  const text = err instanceof Error ? err.message : String(err)
  const m = text.match(/\b(403|451)\b/)
  return m ? Number(m[1]) : 0
}

/** Minimal shape of vitest's test context, so helpers can skip a test from
 *  inside a plain function without importing the runner's types. */
export interface SkippableTest {
  skip: { (note?: string): never; (condition: boolean, note?: string): void }
}

/** Skip — do not fail — when a venue refused this runner's egress. */
export function skipIfEgressRefused(ctx: SkippableTest, venue: string, status: number): void {
  ctx.skip(
    isEgressRefused(status),
    `${venue} refused this runner's egress (HTTP ${status}) — a region/cloud-IP block, `
      + 'not a connector change. Run the suite from a permitted region to cover it.'
  )
}

/**
 * True when fetch never got an HTTP response (DNS/TCP/TLS failed). Distinct from a
 * 5xx from a live host: the runner may simply be unable to reach the venue (egress
 * filter, IPv6 hole, venue firewalled from cloud IPs). A red run here would not say
 * the connector's advertised URL is wrong.
 */
export function isConnectFailure(err: unknown): boolean {
  const codes = new Set<string>()
  const walk = (value: unknown) => {
    if (!value || typeof value !== 'object') return
    const rec = value as { code?: unknown; cause?: unknown; errors?: unknown[] }
    if (typeof rec.code === 'string') codes.add(rec.code)
    if (rec.cause) walk(rec.cause)
    if (Array.isArray(rec.errors)) for (const nested of rec.errors) walk(nested)
  }
  walk(err)
  if (err instanceof Error && err.cause) walk(err.cause)
  for (const code of [
    'ETIMEDOUT',
    'ENETUNREACH',
    'ECONNREFUSED',
    'ECONNRESET',
    'EAI_AGAIN',
    'ENOTFOUND',
    'UND_ERR_CONNECT_TIMEOUT'
  ]) {
    if (codes.has(code)) return true
  }
  const text = err instanceof Error ? `${err.name} ${err.message}` : String(err)
  return /\bfetch failed\b/i.test(text) || /\bAggregateError\b/i.test(text) || /\bConnect Timeout Error\b/i.test(text)
}

/** Skip when the runner could not open a connection to the venue at all. */
export function skipIfConnectFailure(ctx: SkippableTest, venue: string, err: unknown): void {
  ctx.skip(
    isConnectFailure(err),
    `${venue} was unreachable from this runner (${err instanceof Error ? err.message || err.name : String(err)}) `
      + '— a network path problem, not a connector change.'
  )
}

/**
 * Volunteer / free-tier venues occasionally answer 5xx for hours. That is still
 * "the venue is having a bad day", not "our connector advertises the wrong thing",
 * so the live suite skips instead of keeping a tracking issue open for weeks.
 * Retired endpoints (404/410) and new auth walls (401) still fail.
 */
export function isTransientServerError(status: number): boolean {
  return status >= 500 && status <= 599
}

export function skipIfTransientServerError(ctx: SkippableTest, venue: string, status: number): void {
  ctx.skip(
    isTransientServerError(status),
    `${venue} returned HTTP ${status} — transient upstream outage, not a connector change.`
  )
}

export interface LiveResponse {
  status: number
  /** The Access-Control-Allow-Origin header on the ACTUAL response (what a
   *  browser needs to read a cross-origin body), or null when absent. */
  acao: string | null
  /** Parsed JSON body, or the raw text when the body is not JSON. */
  json: unknown
}

/** GET a live endpoint the way a browser would: with an Origin header (unless
 *  disabled) and a real User-Agent. Node's fetch does not enforce the browser's
 *  forbidden-header list, so setting Origin here is what makes the venue's CORS
 *  decision observable from a node test. */
export async function liveGet(
  url: string,
  opts: { origin?: boolean; headers?: Record<string, string> } = {}
): Promise<LiveResponse> {
  const headers: Record<string, string> = { 'user-agent': UA, ...(opts.headers ?? {}) }
  if (opts.origin !== false) headers.origin = ORIGIN
  const res = await fetch(url, { headers, redirect: 'follow' })
  const acao = res.headers.get('access-control-allow-origin')
  const text = await res.text()
  let json: unknown = text
  try {
    json = JSON.parse(text)
  } catch {
    // non-JSON body (error pages, plain-text 401s) stays as text
  }
  return { status: res.status, acao, json }
}

/** POST a live endpoint the way a browser would. Some keyless venues take their
 *  read parameters in a JSON body rather than a query string (Hyperliquid's
 *  `/info` is the whole API), so a GET-only helper cannot reach them at all. */
export async function livePost(
  url: string,
  body: unknown,
  opts: { origin?: boolean; headers?: Record<string, string> } = {}
): Promise<LiveResponse> {
  const headers: Record<string, string> = {
    'user-agent': UA,
    'content-type': 'application/json',
    ...(opts.headers ?? {})
  }
  if (opts.origin !== false) headers.origin = ORIGIN
  // A STRING body is sent verbatim, exactly as ctx.data.http() documents — the query
  // APIs whose query is not JSON (Overpass QL, SPARQL) are unreachable otherwise, and
  // JSON-encoding their query would quote it into something the endpoint rejects.
  const payload = typeof body === 'string' ? body : JSON.stringify(body)
  const res = await fetch(url, { method: 'POST', headers, body: payload, redirect: 'follow' })
  const acao = res.headers.get('access-control-allow-origin')
  const text = await res.text()
  let json: unknown = text
  try {
    json = JSON.parse(text)
  } catch {
    // non-JSON body (error pages, plain-text 401s) stays as text
  }
  return { status: res.status, acao, json }
}

/** Would a browser at ORIGIN be allowed to read this response? (`*` or the
 *  origin reflected — we never send cookies, so wildcard is sufficient.) */
export function corsAllowed(acao: string | null): boolean {
  return acao === '*' || acao === ORIGIN
}

/** Assert a mapped candle series is REAL: non-empty, every OHLC finite and
 *  internally consistent (high/low bracket open/close), times ascending
 *  (non-decreasing — some venues emit duplicate boundary stamps), and — when
 *  `freshWithinSec` is given — the newest candle is recent enough to prove the
 *  data is live, not an archived stub.
 *
 *  `gappyOpen` relaxes the open-containment check for venues whose bucket
 *  `open` is defined as the PREVIOUS bucket's close (BitMEX /trade/bucketed):
 *  after a gap, open can legitimately sit outside the bucket's own high/low. */
export function expectRealCandles(
  candles: Candle[],
  opts: { min?: number; freshWithinSec?: number; gappyOpen?: boolean } = {}
): void {
  const min = opts.min ?? 1
  expect(candles.length).toBeGreaterThanOrEqual(min)
  let prev = -Infinity
  for (const c of candles) {
    expect(Number.isFinite(c.time), `non-finite time in ${JSON.stringify(c)}`).toBe(true)
    for (const k of ['open', 'high', 'low', 'close'] as const) {
      expect(Number.isFinite(c[k]), `non-finite ${k} in ${JSON.stringify(c)}`).toBe(true)
    }
    const hi = opts.gappyOpen ? c.close : Math.max(c.open, c.close)
    const lo = opts.gappyOpen ? c.close : Math.min(c.open, c.close)
    expect(c.high).toBeGreaterThanOrEqual(hi)
    expect(c.low).toBeLessThanOrEqual(lo)
    expect(c.time, 'candle times must ascend').toBeGreaterThanOrEqual(prev)
    prev = c.time
  }
  if (opts.freshWithinSec) {
    const last = candles[candles.length - 1]!
    const age = Math.floor(Date.now() / 1000) - last.time
    expect(age, `newest candle is ${age}s old`).toBeLessThanOrEqual(opts.freshWithinSec)
  }
}

/** Memoize an async discovery step shared by two tests (e.g. resolve a live
 *  market once, then chart it) WITHOUT letting a transient rejection poison the
 *  second test: a rejected promise clears the cache so a retry re-fetches. */
export function lazyShared<T>(fn: () => Promise<T>): () => Promise<T> {
  let cached: Promise<T> | null = null
  return () => {
    if (!cached) {
      cached = fn().catch((err) => {
        cached = null
        throw err
      })
    }
    return cached
  }
}
