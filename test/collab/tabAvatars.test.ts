// The stack width arithmetic, tested on its own because a wrong number here is
// invisible at the call site.
//
// `useHeaderResponsive` decides which screen tabs fit by measuring a hidden mirror
// row. The collaborator stack contributes a fixed width computed from these
// functions, so if `stackCircles` forgets that the "+N" bubble is itself a circle,
// every live tab is measured 14px short — not enough to look broken, just enough
// to push an unrelated screen into the overflow popover.

import { describe, expect, it } from 'vitest'
import {
  TAB_AVATAR_PX,
  TAB_OVERLAP_PX,
  stackCircles,
  stackShape,
  stackWidthPx
} from '~/collab/tabAvatars'

describe('stackCircles', () => {
  it('draws one circle per person while under the cap', () => {
    expect(stackCircles(0, 2)).toBe(0)
    expect(stackCircles(1, 2)).toBe(1)
    expect(stackCircles(2, 2)).toBe(2)
  })

  it('counts the "+N" bubble as a circle once the cap is passed', () => {
    // Three people at max 2 is two faces AND a "+1" — three circles, not two.
    expect(stackCircles(3, 2)).toBe(3)
    expect(stackCircles(5, 2)).toBe(3)
    expect(stackCircles(50, 1)).toBe(2)
  })

  it('never returns more circles than cap + 1, however many people arrive', () => {
    for (const people of [3, 8, 21, 100]) {
      expect(stackCircles(people, 2)).toBeLessThanOrEqual(3)
    }
  })

  it('survives nonsense input rather than producing a NaN width', () => {
    expect(stackCircles(-4, 2)).toBe(0)
    expect(stackCircles(2.7, 2)).toBe(2)
    expect(stackCircles(5, 0)).toBe(2)
  })
})

describe('stackWidthPx', () => {
  it('is zero for an empty stack, so a quiet tab is exactly as wide as before', () => {
    expect(stackWidthPx(0)).toBe(0)
    expect(stackWidthPx(-1)).toBe(0)
  })

  it('matches the Nuxt UI 3xs geometry', () => {
    expect(TAB_AVATAR_PX).toBe(16)
    expect(TAB_OVERLAP_PX).toBe(2)
    expect(stackWidthPx(1)).toBe(16)
    expect(stackWidthPx(2)).toBe(30)
    expect(stackWidthPx(3)).toBe(44)
  })

  it('grows monotonically, and never by more than one avatar per circle', () => {
    let prev = 0
    for (let c = 1; c <= 6; c++) {
      const width = stackWidthPx(c)
      expect(width).toBeGreaterThan(prev)
      expect(width - prev).toBeLessThanOrEqual(TAB_AVATAR_PX)
      prev = width
    }
  })

  it('keeps a live tab within ~48px of a quiet one at the shipped cap', () => {
    // The header's fit arithmetic is tuned around this: a tab must not jump into
    // overflow just because somebody joined.
    expect(stackWidthPx(stackCircles(99, 2))).toBeLessThanOrEqual(48)
  })
})

describe('stackShape', () => {
  it('changes when a collaborator joins or leaves', () => {
    const before = stackShape([{ screenId: 'a', count: 1 }])
    const after = stackShape([{ screenId: 'a', count: 2 }])
    expect(after).not.toBe(before)
  })

  it('is stable across roster reordering, so it cannot thrash the measurer', () => {
    const a = stackShape([
      { screenId: 'a', count: 2 },
      { screenId: 'b', count: 1 }
    ])
    const b = stackShape([
      { screenId: 'b', count: 1 },
      { screenId: 'a', count: 2 }
    ])
    expect(a).toBe(b)
  })

  it('ignores everything that is not a count', () => {
    // The signature is fed from presence, which churns at cursor cadence. If a
    // state change leaked in here, every peer mouse move would re-measure the
    // whole tab strip.
    expect(stackShape([{ screenId: 'a', count: 3 }])).toBe('a:3')
  })
})
