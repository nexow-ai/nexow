// The operator's credit profit margin as the BUY-side UI reads it.
//
// Worth protecting because the number is a pricing contract with the server: the
// Plans / Buy-credits screens advertise a grant derived from this margin and the
// Stripe routes issue a grant derived from the SAME env var. A drift here doesn't
// crash anything — it quietly advertises a grant checkout won't honour. So these
// cases pin the coercion rules: a good value passes through, and every broken
// shape of NUXT_PUBLIC_CREDIT_MARGIN_PCT (missing, string garbage, negative,
// absurd) lands on the documented default rather than making credits free.
//
// The real runtimeConfig is written to rather than mocked: mocking
// useRuntimeConfig wholesale takes the Nuxt test app's own init down with it
// (the router never gets built), and the point here is the value the composable
// actually reads out of `public`.

import { describe, it, expect, afterEach } from 'vitest'
import { DEFAULT_CREDIT_MARGIN_PCT, creditsForUsd } from '~/billing/pricing'
import { useCreditMargin } from '~/composables/account/useCreditMargin'

function publicConfig(): Record<string, unknown> {
  return useRuntimeConfig().public as unknown as Record<string, unknown>
}

/** Set the deploy-time margin as runtimeConfig would carry it, then read it back. */
function withMargin(raw: unknown): number {
  const cfg = publicConfig()
  if (raw === undefined) delete cfg.creditMarginPct
  else cfg.creditMarginPct = raw
  return useCreditMargin()
}

describe('useCreditMargin', () => {
  afterEach(() => {
    delete publicConfig().creditMarginPct
  })

  it('passes a configured numeric margin through untouched', () => {
    expect(withMargin(1150)).toBe(1150)
  })

  it('coerces the env STRING form — NUXT_PUBLIC_* values arrive as text', () => {
    expect(withMargin('250')).toBe(250)
  })

  it('honours an explicit zero margin (selling at cost is a legitimate config)', () => {
    expect(withMargin(0)).toBe(0)
  })

  it('falls back to the shipped default when the key is absent', () => {
    expect(withMargin(undefined)).toBe(DEFAULT_CREDIT_MARGIN_PCT)
  })

  // KNOWN GAP, pinned so a fix is a deliberate change rather than a surprise:
  // an env var that is PRESENT BUT BLANK (`NUXT_PUBLIC_CREDIT_MARGIN_PCT=` in a
  // .env, or a cleared field in a deploy panel) coerces to 0 via Number(''), so
  // it passes the finite/range guard and sells credits at cost. That contradicts
  // resolveMarginPct's own docblock ("a misconfigured env can never make credits
  // free"), and it silently inflates every advertised grant ~5.8×.
  it('currently reads a BLANK env var as a 0% margin (see resolveMarginPct)', () => {
    expect(withMargin('')).toBe(0)
    expect(withMargin('   ')).toBe(0)
    expect(creditsForUsd(1000, withMargin(''))).toBeGreaterThan(
      creditsForUsd(1000, DEFAULT_CREDIT_MARGIN_PCT)
    )
  })

  // A misconfigured deploy must never be able to change what a credit sells for.
  const broken: Array<[label: string, raw: unknown]> = [
    ['unparseable text', 'not-a-number'],
    ['negative (would sell below cost)', -1],
    ['absurdly large', 100_001],
    ['null', null],
    ['a boolean', true],
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY]
  ]
  for (const [label, raw] of broken) {
    it(`falls back to the default for ${label}`, () => {
      expect(withMargin(raw)).toBe(DEFAULT_CREDIT_MARGIN_PCT)
    })
  }

  it('is the value the advertised grant is derived from, so a broken env cannot move a price', () => {
    const advertised = creditsForUsd(1000, withMargin('not-a-number'))
    expect(advertised).toBe(creditsForUsd(1000, DEFAULT_CREDIT_MARGIN_PCT))
    expect(advertised).toBeGreaterThan(0)
  })

  it('a higher margin buys FEWER credits for the same dollars', () => {
    const cheap = creditsForUsd(1000, withMargin(200))
    const dear = creditsForUsd(1000, withMargin(2000))
    expect(dear).toBeLessThan(cheap)
  })
})
