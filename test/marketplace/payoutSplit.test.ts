// @vitest-environment node
//
// The split, on the client side of the payment rail.
//
// Nothing here DECIDES a split — create_marketplace_order does that, server-side, at
// quote time. What these functions do is read the quoted split safely and turn it into
// the transfers one transaction has to carry. Both halves are money-critical in the
// dull way: a leg silently dropped is an author who quietly stops being paid, and a leg
// double-counted is a buyer charged twice for the same claim.

import { describe, it, expect } from 'vitest'
import {
  MAX_PAYOUT_LEGS,
  MAX_ROYALTY_BPS,
  bpsToPercent,
  mergeLegsByWallet,
  parsePayouts,
  payoutTotalUnits,
  percentToBps,
  type PayoutLeg
} from '~/marketplace/usdc'

const SELLER = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU'
const ADA = '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM'
const LIN = 'FhVEcxk9nD3sSXWJHJqLLzGqoVN1kX4nWkFvUsSqjPmZ'

function leg(over: Partial<PayoutLeg> = {}): Record<string, unknown> {
  return { kind: 'seller', wallet: SELLER, username: 'ada', amountUsdc: 17, bps: 0, depth: 0, ...over }
}

describe('parsePayouts', () => {
  it('reads a full quoted split', () => {
    const legs = parsePayouts([
      leg(),
      leg({ kind: 'royalty', wallet: ADA, username: 'ada', amountUsdc: 2, bps: 1000, depth: 1 }),
      leg({ kind: 'royalty', wallet: LIN, username: 'lin', amountUsdc: 1, bps: 500, depth: 2 })
    ])
    expect(legs).toHaveLength(3)
    expect(legs[0]).toMatchObject({ kind: 'seller', wallet: SELLER, amountUsdc: 17 })
    expect(legs[2]).toMatchObject({ kind: 'royalty', wallet: LIN, bps: 500, depth: 2 })
  })

  it('keeps the DAO treasury leg (0180) — a surcharge the buyer must pay too', () => {
    const legs = parsePayouts([leg(), leg({ kind: 'dao', wallet: LIN, username: 'Nexow DAO', amountUsdc: 0.25, bps: 250 })])
    expect(legs.map(l => l.kind)).toEqual(['seller', 'dao'])
    expect(payoutTotalUnits(legs)).toBe(17_250_000n)
  })

  it('drops a leg with no usable address — a transfer nobody can receive is not a leg', () => {
    expect(parsePayouts([leg({ wallet: 'not-an-address' })])).toEqual([])
    expect(parsePayouts([leg({ wallet: '' })])).toEqual([])
  })

  it('drops a leg with no positive amount', () => {
    expect(parsePayouts([leg({ amountUsdc: 0 })])).toEqual([])
    expect(parsePayouts([leg({ amountUsdc: -5 })])).toEqual([])
    expect(parsePayouts([leg({ amountUsdc: Number.NaN })])).toEqual([])
  })

  it('drops a leg with an unrecognised kind rather than guessing one', () => {
    expect(parsePayouts([leg({ kind: 'platform-fee' as PayoutLeg['kind'] })])).toEqual([])
  })

  it('returns nothing for a missing or malformed quote', () => {
    expect(parsePayouts(undefined)).toEqual([])
    expect(parsePayouts(null)).toEqual([])
    expect(parsePayouts({})).toEqual([])
    expect(parsePayouts(['nope', 42, null])).toEqual([])
  })

  it('caps the number of legs, so a runaway quote cannot build an oversized transaction', () => {
    const many = Array.from({ length: 12 }, () => leg({ kind: 'royalty', wallet: ADA }))
    expect(parsePayouts(many)).toHaveLength(MAX_PAYOUT_LEGS)
  })
})

describe('mergeLegsByWallet', () => {
  it('turns each distinct recipient into one transfer', () => {
    const merged = mergeLegsByWallet(parsePayouts([
      leg(),
      leg({ kind: 'royalty', wallet: ADA, amountUsdc: 2 })
    ]))
    expect(merged).toHaveLength(2)
    expect(merged.find((m) => m.wallet === SELLER)!.units).toBe(17_000_000n)
    expect(merged.find((m) => m.wallet === ADA)!.units).toBe(2_000_000n)
  })

  it('ADDS legs that share a wallet instead of emitting two transfers', () => {
    // One account can appear twice in a lineage under a single payout address. On
    // chain that is one balance, and the verifier checks it as one.
    const merged = mergeLegsByWallet(parsePayouts([
      leg({ kind: 'royalty', wallet: ADA, amountUsdc: 2 }),
      leg({ kind: 'royalty', wallet: ADA, amountUsdc: 1 })
    ]))
    expect(merged).toEqual([{ wallet: ADA, units: 3_000_000n }])
  })

  it('converts cents exactly, without floating point', () => {
    const merged = mergeLegsByWallet(parsePayouts([leg({ amountUsdc: 0.1 }), leg({ wallet: ADA, amountUsdc: 0.2 })]))
    const total = merged.reduce((sum, m) => sum + m.units, 0n)
    // 0.1 + 0.2 is the canonical float trap; in base units it is simply 300000.
    expect(total).toBe(300_000n)
  })
})

describe('payoutTotalUnits', () => {
  it('is what the buyer actually spends — royalties are part of the price, not an extra', () => {
    const legs = parsePayouts([
      leg({ amountUsdc: 17 }),
      leg({ kind: 'royalty', wallet: ADA, amountUsdc: 2 }),
      leg({ kind: 'royalty', wallet: LIN, amountUsdc: 1 })
    ])
    expect(payoutTotalUnits(legs)).toBe(20_000_000n)
  })

  it('is zero for an empty split', () => {
    expect(payoutTotalUnits([])).toBe(0n)
  })
})

describe('royalty percentages', () => {
  it('round-trips the values the dialog offers', () => {
    for (const percent of [0, 5, 10, 20, 30]) {
      expect(bpsToPercent(percentToBps(percent))).toBe(percent)
    }
  })

  it('clamps at 30%, which is the ceiling the database also enforces', () => {
    expect(percentToBps(45)).toBe(MAX_ROYALTY_BPS)
    expect(percentToBps(1000)).toBe(MAX_ROYALTY_BPS)
    expect(bpsToPercent(MAX_ROYALTY_BPS)).toBe(30)
  })

  it('never produces a negative claim', () => {
    expect(percentToBps(-10)).toBe(0)
  })

  it('handles fractional percentages without drifting', () => {
    expect(percentToBps(2.5)).toBe(250)
    expect(bpsToPercent(250)).toBe(2.5)
  })
})
