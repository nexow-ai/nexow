// Which off-screen screens keep live runtimes (see app/widgets/screenBudget.ts).
import { describe, expect, it } from 'vitest'
import { defaultLiveBudget, pickLiveScreens } from '~/widgets/screenBudget'

const screens = (...widgets: number[]) => widgets.map((n, i) => ({ id: `s${i + 1}`, widgets: n }))

describe('pickLiveScreens', () => {
  it('always keeps the screen on display, whatever it weighs', () => {
    const live = pickLiveScreens(screens(40, 1), 's1', [], 6)
    expect(live.has('s1')).toBe(true)
    // ...and the budget is still available to the others: the active screen is not charged.
    expect(live.has('s2')).toBe(true)
  })

  it('spends the budget on recently shown screens before neighbours', () => {
    // 4 widgets each, budget 8: room for two besides the active one.
    const live = pickLiveScreens(screens(4, 4, 4, 4, 4), 's1', ['s5', 's4', 's1'], 8)
    expect([...live].sort()).toEqual(['s1', 's4', 's5'])
  })

  it('fills what is left with the neighbours of the active screen, nearest first', () => {
    const live = pickLiveScreens(screens(4, 4, 4, 4, 4), 's3', [], 8)
    expect([...live].sort()).toEqual(['s2', 's3', 's4'])
  })

  it('skips a screen that does not fit rather than stopping at it', () => {
    // s2 (10) is too big for a budget of 6; s4 (3) and s5 (3) still fit.
    const live = pickLiveScreens(screens(1, 10, 3, 3, 3), 's1', [], 6)
    expect(live.has('s2')).toBe(false)
    expect(live.has('s3')).toBe(true)
    expect(live.has('s4')).toBe(true)
    expect(live.has('s5')).toBe(false)
  })

  it('keeps empty screens for free', () => {
    const live = pickLiveScreens(screens(0, 0, 9, 0), 's3', [], 0)
    expect([...live].sort()).toEqual(['s1', 's2', 's3', 's4'])
  })

  it('ignores recency entries for screens that no longer exist', () => {
    const live = pickLiveScreens(screens(1, 1), 's1', ['gone', 's2'], 1)
    expect([...live].sort()).toEqual(['s1', 's2'])
  })
})

describe('defaultLiveBudget', () => {
  it('scales with the device', () => {
    expect(defaultLiveBudget({ hardwareConcurrency: 16, deviceMemory: 16 })).toBe(24)
    expect(defaultLiveBudget({ hardwareConcurrency: 6, deviceMemory: 8 })).toBe(12)
    expect(defaultLiveBudget({ hardwareConcurrency: 4, deviceMemory: 8 })).toBe(6)
    expect(defaultLiveBudget({ hardwareConcurrency: 16, deviceMemory: 4 })).toBe(6)
  })
})
