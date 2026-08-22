// @vitest-environment node
// DO THE TEMPLATES ACTUALLY RUN? — the live guard on app/bots/starters.ts.
//
// A template is a two-tap promise: tap it, deploy, and a working bot exists. Everything
// upstream of the actual fetch already passes for a broken one — the spec validates, the
// form renders, the deploy succeeds — and the only place a template pointed at an
// unreachable venue or a malformed symbol shows up is the run log of a bot the user has
// already walked away from. Auto-pause then switches it off after ten failures.
//
// So this runs each instant template end to end against the REAL upstream: fetch its
// source exactly as the runtime would, then feed the candles through its own processor.
// It does NOT assert that a condition fires — most of these are waiting for something
// that is not currently true, which is the point of them — only that the data arrives in
// the shape the processor can read and that running it does not throw.
//
// The $fetch polyfill note from live-serverside.test.ts applies here too.

import { describe, it, expect, beforeAll } from 'vitest'
import { ofetch } from 'ofetch'
import { BOT_STARTERS } from '~/bots/starters'
import { builderToSpec } from '~/bots/builder'
import { KEYLESS_PROVIDERS } from '~/bots/keylessProviders'
import { validateSpec, runProcessor, PROCESSORS } from '~/bots/contract'

const LIVE = process.env.NEXOW_LIVE === '1'
const NET = { timeout: 45_000, retry: 2 } as const

const INSTANT = BOT_STARTERS.filter((s) => s.requires === 'none')

beforeAll(() => {
  ;(globalThis as unknown as { $fetch: unknown }).$fetch ??= ofetch
})

describe.runIf(LIVE)('live: every instant template runs against real data', () => {
  it.each(INSTANT.map((s) => [s.id, s] as const))('%s', NET, async (_id, starter) => {
    const builder = starter.build()
    const check = validateSpec(builderToSpec(builder))
    expect(check.ok, `${starter.id} does not validate`).toBe(true)
    if (!check.ok) return
    const spec = check.spec

    const provider = KEYLESS_PROVIDERS[spec.source.provider]
    expect(provider, `${starter.id} sources from '${spec.source.provider}', unreachable by a bot`).toBeTruthy()

    const candles = await provider!.fetchHistory!(
      { symbol: spec.source.symbol!, interval: spec.source.interval!, limit: spec.source.limit ?? 100 } as never,
      undefined as never
    )
    expect(Array.isArray(candles)).toBe(true)
    for (const c of candles) {
      for (const v of [c.open, c.high, c.low, c.close]) expect(Number.isFinite(v)).toBe(true)
      expect(c.high).toBeGreaterThanOrEqual(c.low)
    }

    // An event feed can legitimately be empty (a quiet week above M5.5) — that is a real
    // answer, not a failure, and the processor must survive it.
    const needsHistory = PROCESSORS[spec.processor].dataKind === 'candles'
    if (needsHistory && spec.source.provider !== 'usgs_earthquake') {
      expect(candles.length, `${starter.id} got no candles — this bot could never fire`).toBeGreaterThan(0)
    }

    // The processor itself must not throw on what the venue actually returned. Whether it
    // FIRES is not asserted: most of these wait for something that is not true right now.
    const out = runProcessor(spec, candles, {}, Date.now())
    expect(out, `${starter.id} processor returned nothing`).toBeTruthy()
    expect(Array.isArray(out.signals)).toBe(true)
  })

  it('covers the catalog the gallery advertises', () => {
    expect(INSTANT.length).toBeGreaterThanOrEqual(12)
  })
})
