// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { creditsForVmMinutes, creditsPerHourForVm, creditsForVmStorageMinutes } from '~/codegen/credits'

describe('creditsForVmMinutes', () => {
  it('is zero for invalid input', () => {
    expect(creditsForVmMinutes(0, 10)).toBe(0)
    expect(creditsForVmMinutes(-1, 10)).toBe(0)
    expect(creditsForVmMinutes(5, 0)).toBe(0)
    expect(creditsForVmMinutes(5, -3)).toBe(0)
  })

  it('an hour equals the per-hour helper', () => {
    expect(creditsForVmMinutes(3, 60)).toBe(creditsPerHourForVm(3))
  })

  it('grows with time and never decreases', () => {
    const a = creditsForVmMinutes(5, 10)
    const b = creditsForVmMinutes(5, 20)
    const c = creditsForVmMinutes(5, 60)
    expect(b).toBeGreaterThanOrEqual(a)
    expect(c).toBeGreaterThanOrEqual(b)
  })

  it('ceils ONCE over the interval — cheaper than naive per-minute ceil', () => {
    // The meter charges cumulative-minus-already-paid, so a cheap rate is not inflated
    // by rounding each minute up to a whole credit.
    const perMinuteCeil = 60 * creditsForVmMinutes(1, 1)
    const wholeHour = creditsForVmMinutes(1, 60)
    expect(wholeHour).toBeLessThan(perMinuteCeil)
  })

  it('markup raises the charge', () => {
    const base = creditsForVmMinutes(10, 60, 0)
    const marked = creditsForVmMinutes(10, 60, 100)
    expect(marked).toBeGreaterThan(base)
  })
})

describe('creditsForVmStorageMinutes', () => {
  it('is zero for invalid input', () => {
    expect(creditsForVmStorageMinutes(0, 40, 60)).toBe(0)
    expect(creditsForVmStorageMinutes(2, 0, 60)).toBe(0)
    expect(creditsForVmStorageMinutes(2, 40, 0)).toBe(0)
  })

  it('is far cheaper than running compute for the same wall time', () => {
    // A hibernated 40 GB disk for an hour costs a tiny fraction of running a VM for it.
    const storageHour = creditsForVmStorageMinutes(2, 40, 60)
    const computeHour = creditsForVmMinutes(2, 60)
    expect(storageHour).toBeLessThan(computeHour)
  })
})
