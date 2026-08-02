// The numbers a marketplace card draws, and the two judgement calls in them.
//
// Compact notation has to be COMPACT without being a lie: 999 is not "1k", and a
// card that rounded it up would be overstating a listing by a thousandth of nothing
// but would still be wrong on the one figure people read as fact.
//
// And zeroes are DROPPED, which is the more consequential rule: a freshly published
// listing that says "0 installs · 0 forks · 0 likes" reads as rejected rather than
// as new. Absent means absent.

import { describe, it, expect } from 'vitest'
import { cardStats, compactCount } from '~/marketplace/cardStats'

const label = (id: string, value: number) => `${value} ${id}`

describe('compactCount', () => {
  it('spells small numbers out', () => {
    expect(compactCount(0)).toBe('0')
    expect(compactCount(7)).toBe('7')
    expect(compactCount(999)).toBe('999')
  })

  it('does not round a 999 up into a thousand', () => {
    expect(compactCount(999)).toBe('999')
    expect(compactCount(1000)).toBe('1k')
  })

  it('keeps one decimal below 10k and drops it above', () => {
    expect(compactCount(1200)).toBe('1.2k')
    expect(compactCount(9900)).toBe('9.9k')
    expect(compactCount(15_400)).toBe('15k')
    expect(compactCount(999_000)).toBe('999k')
  })

  it('carries on into millions', () => {
    expect(compactCount(2_400_000)).toBe('2.4M')
    expect(compactCount(24_000_000)).toBe('24M')
  })

  it('degrades junk to zero rather than to NaN on a card', () => {
    expect(compactCount(Number.NaN)).toBe('0')
    expect(compactCount(-5)).toBe('0')
    expect(compactCount(Number.POSITIVE_INFINITY)).toBe('0')
  })
})

describe('cardStats', () => {
  it('drops every zero, so a new listing shows nothing rather than a row of noughts', () => {
    const stats = cardStats(
      { installCount: 0, viewCount: 0, forkCount: 0, likeCount: 0, commentCount: 0 },
      label
    )
    expect(stats).toEqual([])
  })

  it('orders by how much the signal says: installs, then forks, then interest', () => {
    const stats = cardStats(
      { installCount: 3, viewCount: 90, forkCount: 1, likeCount: 12, commentCount: 4 },
      label
    )
    expect(stats.map((s) => s.id)).toEqual(['installs', 'forks', 'views', 'likes', 'comments'])
  })

  it('keeps the strongest signals when the card only has room for two', () => {
    const stats = cardStats({ installCount: 3, viewCount: 90, likeCount: 12 }, label, 2)
    expect(stats.map((s) => s.id)).toEqual(['installs', 'views'])
  })

  it('carries an icon and a spelled-out label per stat', () => {
    const [installs] = cardStats({ installCount: 4 }, label)
    expect(installs?.icon).toBe('i-lucide-download')
    expect(installs?.value).toBe(4)
    expect(installs?.label).toBe('4 installs')
  })

  it('treats a missing counter as absent, not as a hole in the row', () => {
    const stats = cardStats({ forkCount: 2 }, label)
    expect(stats.map((s) => s.id)).toEqual(['forks'])
  })
})
