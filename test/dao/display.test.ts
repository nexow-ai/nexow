// A treasury balance the chain could not be read for shows as unknown, never as 0.

import { describe, expect, it } from 'vitest'
import { UNKNOWN_BALANCE, daoCountdown, daoElapsed, lamportsToSol, usdcUnitsLabel } from '~/dao/display'

describe('treasury balance labels', () => {
  it('shows an unread balance as unknown', () => {
    expect(usdcUnitsLabel(null)).toBe(UNKNOWN_BALANCE)
    expect(lamportsToSol(null)).toBe(UNKNOWN_BALANCE)
  })

  it('formats read balances', () => {
    expect(usdcUnitsLabel('992000000')).toBe('992 USDC')
    expect(usdcUnitsLabel('1234500')).toBe('1.23 USDC')
    expect(lamportsToSol(49_161_800)).toBe((0.049).toLocaleString(undefined, { maximumFractionDigits: 3 }))
  })

  it('shows 0 while the overview has not loaded yet', () => {
    expect(usdcUnitsLabel(undefined)).toBe('0 USDC')
  })
})

// Votes on a test realm last minutes: the clock has to show seconds under an hour,
// and stop (null) the moment the window closes rather than counting into negatives.
describe('the ballot clock', () => {
  const now = Date.parse('2026-11-13T12:00:00Z')
  const at = (ms: number) => new Date(now + ms).toISOString()

  it('counts minutes and seconds under an hour', () => {
    expect(daoCountdown(at(2 * 60_000 + 5_000), now)?.label).toBe('2:05')
    expect(daoCountdown(at(9_000), now)?.label).toBe('0:09')
  })

  it('switches to hours, then days, as the window grows', () => {
    expect(daoCountdown(at(2 * 3_600_000 + 5 * 60_000), now)?.label).toBe('2h 05m')
    expect(daoCountdown(at(3 * 86_400_000 + 4 * 3_600_000), now)?.label).toBe('3d 04h')
  })

  it('is null once the window has closed, or when there is none', () => {
    expect(daoCountdown(at(-1), now)).toBeNull()
    expect(daoCountdown(null, now)).toBeNull()
    expect(daoCountdown('not a date', now)).toBeNull()
  })

  it('says how much of a window has gone, clamped to 0..1', () => {
    expect(daoElapsed(at(-60_000), at(60_000), now)).toBeCloseTo(0.5)
    expect(daoElapsed(at(-120_000), at(-60_000), now)).toBe(1)
    expect(daoElapsed(at(60_000), at(120_000), now)).toBe(0)
    expect(daoElapsed(null, at(60_000), now)).toBe(0)
  })
})
