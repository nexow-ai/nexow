// The canvas's "something is composing this screen" marks. They are the only
// reason an AI-composed dashboard reads as an arrangement instead of a jump, and
// they are transient by construction: a mark that could get stuck would leave a
// box permanently lit with no call site able to clear it.
import { describe, it, expect, beforeEach, vi } from 'vitest'
import {
  useLayoutChoreography,
  markArranging,
  markArriving,
  clearChoreography,
  ARRIVE_MS,
  ARRANGE_MS,
  LAND_MS
} from '~/composables/widgets/useLayoutChoreography'

describe('useLayoutChoreography', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    clearChoreography()
  })

  it('marks a new box as arriving and expires the mark on its own', () => {
    const { isArriving } = useLayoutChoreography()
    markArriving('w1')
    expect(isArriving('w1')).toBe(true)
    vi.advanceTimersByTime(ARRIVE_MS - 1)
    expect(isArriving('w1')).toBe(true)
    vi.advanceTimersByTime(2)
    expect(isArriving('w1')).toBe(false)
  })

  it('marks a whole arrangement at once', () => {
    const { arranging, isArranging } = useLayoutChoreography()
    markArranging(['a', 'b', 'c'])
    expect(arranging.value).toEqual(['a', 'b', 'c'])
    expect(isArranging('b')).toBe(true)
    vi.advanceTimersByTime(ARRANGE_MS + 1)
    expect(arranging.value).toEqual([])
  })

  it('re-marking restarts the timer instead of stacking duplicates', () => {
    const { arranging, isArranging } = useLayoutChoreography()
    markArranging(['a'])
    vi.advanceTimersByTime(ARRANGE_MS - 50)
    markArranging(['a'])
    expect(arranging.value).toEqual(['a']) // still one entry
    // Would already have expired on the first timer; the restart keeps it lit.
    vi.advanceTimersByTime(100)
    expect(isArranging('a')).toBe(true)
    vi.advanceTimersByTime(ARRANGE_MS)
    expect(isArranging('a')).toBe(false)
  })

  it('clearChoreography drops every mark and its pending timer', () => {
    const { arriving, arranging } = useLayoutChoreography()
    markArriving('w1')
    markArranging(['w1', 'w2'])
    clearChoreography()
    expect(arriving.value).toEqual([])
    expect(arranging.value).toEqual([])
    // No timer survives to resurrect (or re-clear) anything.
    vi.advanceTimersByTime(ARRIVE_MS + ARRANGE_MS)
    expect(arriving.value).toEqual([])
    expect(arranging.value).toEqual([])
  })

  it('ignores an empty arrangement', () => {
    const { arranging } = useLayoutChoreography()
    markArranging([])
    expect(arranging.value).toEqual([])
  })
})

describe('landing / settling (the link-opens-a-website flight)', () => {
  it('hides a box, then reveals it when the flyer lands', () => {
    const { isLanding, isSettling, markLanding, clearLanding, markSettling } = useLayoutChoreography()
    markLanding('w1')
    expect(isLanding('w1')).toBe(true)
    clearLanding('w1')
    expect(isLanding('w1')).toBe(false)
    markSettling('w1')
    expect(isSettling('w1')).toBe(true)
  })

  it('self-expires so a crashed flight can never leave an invisible widget', async () => {
    const { isLanding, markLanding } = useLayoutChoreography()
    vi.useFakeTimers()
    try {
      markLanding('w2')
      expect(isLanding('w2')).toBe(true)
      vi.advanceTimersByTime(LAND_MS + 10)
      expect(isLanding('w2')).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('clearLanding on an unknown id is a no-op', () => {
    const { clearLanding, isLanding } = useLayoutChoreography()
    expect(() => clearLanding('nope')).not.toThrow()
    expect(isLanding('nope')).toBe(false)
  })

  it('clearChoreography drops the new marks too', () => {
    const { markLanding, markSettling, isLanding, isSettling, clearChoreography } = useLayoutChoreography()
    markLanding('w3')
    markSettling('w3')
    clearChoreography()
    expect(isLanding('w3')).toBe(false)
    expect(isSettling('w3')).toBe(false)
  })
})
