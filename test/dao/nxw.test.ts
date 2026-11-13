// NXW's supply over time is rebuilt from the latest mints the chain lists and the
// supply NOW, walking backwards — so a history cut short still ends on the true supply.

import { describe, expect, it } from 'vitest'
import { nxwUnits, supplyHistory } from '~/dao/nxw'

describe('NXW supply over time', () => {
  const t0 = Date.parse('2026-11-13T12:00:00Z')

  it('ends on the supply now, one point per mint, plus where it stood before them', () => {
    const points = supplyHistory([
      { signature: 'b', t: t0 + 2000, amount: 120, wallet: null },
      { signature: 'a', t: t0 + 1000, amount: 250, wallet: null },
      { signature: 'c', t: t0 + 3000, amount: 500, wallet: null }
    ], 870, t0 + 5000)

    expect(points).toEqual([
      { t: t0 + 999, value: 0 },
      { t: t0 + 1000, value: 250 },
      { t: t0 + 2000, value: 370 },
      { t: t0 + 3000, value: 870 },
      { t: t0 + 5000, value: 870 }
    ])
  })

  it('starts above zero when older mints fell outside the window it read', () => {
    const points = supplyHistory([{ signature: 'x', t: t0, amount: 100, wallet: null }], 1100, t0 + 10)
    expect(points[0]).toEqual({ t: t0 - 1, value: 1000 })
    expect(points.at(-1)).toEqual({ t: t0 + 10, value: 1100 })
  })

  it('is a single "now" point before anything is minted', () => {
    expect(supplyHistory([], 0, t0)).toEqual([{ t: t0, value: 0 }])
  })

  it('converts whole NXW to base units without float drift', () => {
    expect(nxwUnits(1)).toBe(1_000_000n)
    expect(nxwUnits(0.1 + 0.2)).toBe(300_000n)
  })
})
