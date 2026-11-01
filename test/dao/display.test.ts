// A treasury balance the chain could not be read for shows as unknown, never as 0.

import { describe, expect, it } from 'vitest'
import { UNKNOWN_BALANCE, lamportsToSol, usdcUnitsLabel } from '~/dao/display'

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
