// SOL/USD for minting NXW with SOL: Pyth's Hermes first, Coinbase spot as the fallback.
//
// One answer per isolate per minute (a miss is remembered for a few seconds, so a dead
// feed doesn't make every panel load wait out two timeouts). Each source gets ~3 s.
// Nothing here throws: no answer is `null`, and the mint with SOL is then unavailable.
//
// The NXW price in SOL is rounded UP to a whole lamport, so the treasury never takes
// less than the USD price, and lamports for a mint are exact integer maths on it.

import { NXW_PRICE_USDC } from '../../../app/dao/nxw'

const HERMES_SOL_USD_ID = 'ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d'
export const HERMES_URL = `https://hermes.pyth.network/v2/updates/price/latest?ids[]=0x${HERMES_SOL_USD_ID}`
export const COINBASE_URL = 'https://api.coinbase.com/v2/prices/SOL-USD/spot'

const PRICE_TTL_MS = 60_000
const MISS_TTL_MS = 15_000
const FETCH_TIMEOUT_MS = 3_000
/** A Pyth price older than this is not a price (the feed stalled). */
const MAX_PRICE_AGE_S = 5 * 60
/** Pyth's confidence interval wider than this share of the price: too uncertain to sell at. */
const MAX_CONF_RATIO = 0.02
/** Outside this band the answer is a broken feed, not SOL's price. */
const SANE_MIN_USD = 0.5
const SANE_MAX_USD = 100_000

const LAMPORTS_PER_SOL = 1_000_000_000

function sane(usd: number): number | null {
  return Number.isFinite(usd) && usd >= SANE_MIN_USD && usd <= SANE_MAX_USD ? usd : null
}

/** Hermes `/v2/updates/price/latest` → SOL/USD (price × 10^expo), or null. */
export function parseHermes(body: unknown, nowMs = Date.now()): number | null {
  const parsed = (body as { parsed?: unknown } | null)?.parsed
  if (!Array.isArray(parsed)) return null
  const entry = parsed.find(p => String((p as { id?: unknown })?.id ?? '').replace(/^0x/, '').toLowerCase() === HERMES_SOL_USD_ID) as
    | { price?: { price?: unknown; conf?: unknown; expo?: unknown; publish_time?: unknown } }
    | undefined
  const p = entry?.price
  if (!p) return null
  const expo = Number(p.expo)
  const raw = Number(p.price)
  if (!Number.isInteger(expo) || !Number.isFinite(raw) || raw <= 0) return null
  const usd = raw * 10 ** expo
  const conf = Number(p.conf)
  if (Number.isFinite(conf) && conf * 10 ** expo > usd * MAX_CONF_RATIO) return null
  const published = Number(p.publish_time)
  if (Number.isFinite(published) && nowMs / 1000 - published > MAX_PRICE_AGE_S) return null
  return sane(usd)
}

/** Coinbase `/v2/prices/SOL-USD/spot` → SOL/USD, or null. */
export function parseCoinbase(body: unknown): number | null {
  const data = (body as { data?: { amount?: unknown; base?: unknown; currency?: unknown } } | null)?.data
  if (!data) return null
  if ((data.base && data.base !== 'SOL') || (data.currency && data.currency !== 'USD')) return null
  return sane(Number(data.amount))
}

async function fetchJson(url: string): Promise<unknown> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)
  try {
    const res = await fetch(url, { headers: { accept: 'application/json' }, signal: controller.signal })
    if (!res.ok) return null
    return await res.json()
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

let cache: { at: number; usd: number | null } | null = null
let inflight: Promise<number | null> | null = null

async function readSolUsd(): Promise<number | null> {
  const pyth = parseHermes(await fetchJson(HERMES_URL))
  if (pyth != null) return pyth
  return parseCoinbase(await fetchJson(COINBASE_URL))
}

/** SOL/USD now (cached per isolate), or null when no source answered. */
export async function solUsdPrice(): Promise<number | null> {
  if (cache && Date.now() - cache.at < (cache.usd == null ? MISS_TTL_MS : PRICE_TTL_MS)) return cache.usd
  inflight ??= readSolUsd()
    .catch(() => null)
    .then((usd) => {
      cache = { at: Date.now(), usd }
      return usd
    })
    .finally(() => {
      inflight = null
    })
  return inflight
}

/** SOL per whole NXW at a SOL/USD price, rounded up to a whole lamport. */
export function priceSolFromUsd(solUsd: number): number {
  return Math.ceil((NXW_PRICE_USDC * LAMPORTS_PER_SOL) / solUsd) / LAMPORTS_PER_SOL
}

/** SOL per whole NXW right now, or null when SOL minting can't be priced. */
export async function nxwPriceSol(): Promise<number | null> {
  const usd = await solUsdPrice()
  return usd == null ? null : priceSolFromUsd(usd)
}

/** Lamports for `amount` whole NXW at `priceSol`: ceil(amount × priceSol × 1e9). A price
 *  already in whole lamports (what nxwPriceSol hands out) multiplies exactly, so float
 *  noise never rounds a lamport up. */
export function nxwLamports(amount: number, priceSol: number): bigint {
  const perNxw = priceSol * LAMPORTS_PER_SOL
  const whole = Math.round(perNxw)
  if (Math.abs(perNxw - whole) < 1e-6) return BigInt(amount) * BigInt(whole)
  return BigInt(Math.ceil(amount * perNxw))
}

/** Test hook. */
export function __resetSolPriceForTests(): void {
  cache = null
  inflight = null
}
