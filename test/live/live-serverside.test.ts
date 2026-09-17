// @vitest-environment node
// CAN A BOT ACTUALLY READ THIS VENUE? — the live guard on app/bots/keylessProviders.ts.
//
// A bot or deployed agent runs in the cloud on a Nitro tick with no browser tab and
// no page origin. That breaks a class of adapter the widget sandbox never notices:
// one whose fetchHistory calls the RELATIVE `/api/connections/<venue>` proxy. In a
// browser that resolves against the page; server-side there is nothing to resolve
// against and every tick throws `Failed to parse URL from /api/connections/kucoin`.
// Reading the adapter source does not settle it either — the proxy call is often
// buried behind a shared helper, and several adapters use the proxy for KEYED
// account calls while fetching public candles directly.
//
// So this file settles it by calling the real thing against the real venue. Every
// provider offered to the bot codegen must return real candles here; if one starts
// routing through the proxy, this goes red instead of a user's bot silently failing
// on every tick.
//
// ONE ENVIRONMENT NOTE, and it matters: `$fetch` is a global Nitro provides at
// runtime, and a bare node test env has none. Without the polyfill below EVERY
// adapter that uses $fetch fails with "$fetch is not defined" — which looks exactly
// like the proxy bug while proving nothing. Polyfilling it with ofetch (what Nitro
// uses) makes this measure the REAL hazard: absolute URLs succeed, relative ones
// fail to parse, same as in production.

import { describe, it, expect, beforeAll } from 'vitest'
import { ofetch } from 'ofetch'
import { KEYLESS_PROVIDERS, KEYLESS_PROVIDER_IDS } from '~/bots/keylessProviders'
import { PROVIDERS } from '~/connections'
import { egressRefusedStatus, skipIfEgressRefused } from './liveHelpers'

const LIVE = process.env.NEXOW_LIVE === '1'
const NET = { timeout: 45_000, retry: 2 } as const

/** Venues proven to be proxy-bound — they must never reach the bot runtime. */
const PROXY_BOUND = ['kucoin', 'kalshi']

beforeAll(() => {
  ;(globalThis as unknown as { $fetch: unknown }).$fetch ??= ofetch
})

describe.runIf(LIVE)('live: server-side reachability (bot/agent data sources)', () => {
  // `it.for`, not `it.each`: only `for` hands the callback a test CONTEXT, and the
  // egress-refusal branch below needs ctx.skip. With `each` the second argument is
  // simply undefined, so the skip would throw instead of skipping.
  it.for(KEYLESS_PROVIDER_IDS)('%s serves candles with no browser and no proxy', NET, async (id, ctx) => {
    const provider = KEYLESS_PROVIDERS[id]!
    const symbol = provider.spec?.symbolExamples?.[0]
    expect(symbol, `${id} offers no symbolExample, so a bot has nothing to ask for`).toBeTruthy()

    // Bybit (403) and Binance (451) refuse this runner's US cloud IP outright. That
    // is a region block on the RUNNER, not a proxy-bound adapter — the one thing
    // this file exists to catch — so it skips rather than accusing the connector.
    let candles
    try {
      candles = await provider.fetchHistory!({ symbol: symbol!, interval: '1h', limit: 10 } as never, undefined as never)
    } catch (err) {
      skipIfEgressRefused(ctx, id, egressRefusedStatus(err))
      throw err
    }

    expect(Array.isArray(candles), `${id} returned a non-array from fetchHistory`).toBe(true)
    expect(candles.length, `${id} returned no candles — a bot on this venue would never fire`).toBeGreaterThan(0)
    for (const c of candles) {
      for (const v of [c.open, c.high, c.low, c.close]) expect(Number.isFinite(v)).toBe(true)
      expect(c.high).toBeGreaterThanOrEqual(c.low)
      expect(c.time).toBeGreaterThan(0)
    }
  })

  it('keeps proxy-bound venues out of the bot runtime', () => {
    for (const id of PROXY_BOUND) {
      // Guard the premise too: if one of these ever stops existing, this test is
      // asserting nothing and should be revisited rather than quietly passing.
      expect(PROVIDERS[id], `${id} no longer exists — re-check this exclusion`).toBeTruthy()
      expect(
        KEYLESS_PROVIDER_IDS,
        `${id} routes history through the relative /api/connections proxy and cannot resolve server-side`
      ).not.toContain(id)
    }
  })

  // Prediction-market slugs settle and disappear. When these rot the fix is to pick
  // live ones — but we only find out if something asks the venue.
  it('polymarket still resolves every slug it advertises', NET, async () => {
    const polymarket = PROVIDERS.polymarket!
    const examples = polymarket.spec?.symbolExamples ?? []
    expect(examples.length).toBeGreaterThan(0)

    const dead: string[] = []
    for (const slug of examples) {
      try {
        const candles = await polymarket.fetchHistory!({ symbol: slug, interval: '1h', limit: 5 } as never, undefined as never)
        if (!candles.length) dead.push(`${slug} (resolved but returned no history)`)
      } catch (err) {
        dead.push(`${slug} (${(err as Error).message})`)
      }
    }
    expect(dead, 'advertised Polymarket slugs no longer resolve — update spec.symbolExamples').toEqual([])
  })
})
