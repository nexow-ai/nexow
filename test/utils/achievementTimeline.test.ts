// @vitest-environment node
import { describe, it, expect } from 'vitest'
import type { NoticeEvent } from '~/account/noticeEvent'
import {
  achievementTimelineFromNotices,
  groupTimelineByDay,
  timelineDayKey,
  unlockDatesFromNotices
} from '~/utils/achievementTimeline'

function notice(partial: Partial<NoticeEvent> & Pick<NoticeEvent, 'id' | 'at' | 'title'>): NoticeEvent {
  return {
    level: 'success',
    kind: 'achievement',
    source: 'reputation',
    ...partial
  }
}

describe('achievementTimelineFromNotices', () => {
  it('carries the credits an unlock paid, and only a positive number', () => {
    const [paid, legacy, bogus] = achievementTimelineFromNotices([
      notice({ id: 'a', at: 3000, title: 'paid', meta: { badge: 'pioneer', tier: 2, credits: 10_000 } }),
      // Rows written before unlocks recorded what they paid.
      notice({ id: 'b', at: 2000, title: 'legacy', meta: { badge: 'pioneer', tier: 1 } }),
      notice({ id: 'c', at: 1000, title: 'bogus', meta: { badge: 'pioneer', tier: 1, credits: 0 } })
    ])
    expect(paid!.credits).toBe(10_000)
    expect(legacy!.credits).toBeUndefined()
    expect(bogus!.credits).toBeUndefined()
  })

  it('keeps achievement rows with badge meta and sorts newest first', () => {
    const entries = achievementTimelineFromNotices([
      notice({
        id: 'a',
        at: 1000,
        title: 'old',
        meta: { badge: 'pioneer', tier: 1 }
      }),
      notice({
        id: 'b',
        at: 3000,
        title: 'new',
        meta: { badge: 'architect', tier: 2 }
      }),
      notice({
        id: 'tip',
        at: 4000,
        title: 'tip',
        kind: 'tip',
        meta: { badge: 'ignored' }
      }),
      notice({
        id: 'bad',
        at: 5000,
        title: 'no badge',
        meta: { tier: 1 }
      })
    ])

    expect(entries.map((e) => e.id)).toEqual(['b', 'a'])
    expect(entries[0]).toMatchObject({
      badgeId: 'architect',
      tier: 2,
      icon: 'i-lucide-blocks'
    })
    expect(entries[1]?.icon).toBe('i-lucide-rocket')
  })

  it('preserves rare and legendary flags and resolves prestige icons', () => {
    const [rare] = achievementTimelineFromNotices([
      notice({
        id: 'r',
        at: 1,
        title: 'rare',
        meta: { badge: 'oracle', tier: 3, rare: true }
      })
    ])
    expect(rare).toMatchObject({ rare: true, icon: 'i-lucide-scroll-text', tier: 3 })

    const [legend] = achievementTimelineFromNotices([
      notice({
        id: 'l',
        at: 1,
        title: 'legend',
        meta: { badge: 'folkHero', tier: 3, legendary: true }
      })
    ])
    expect(legend).toMatchObject({ legendary: true, icon: 'i-lucide-crown' })
  })

  it('coerces string tiers from jsonb-safe meta', () => {
    const [row] = achievementTimelineFromNotices([
      notice({
        id: 's',
        at: 1,
        title: 'silver',
        meta: { badge: 'storyteller', tier: '2' }
      })
    ])
    expect(row?.tier).toBe(2)
  })
})

describe('unlockDatesFromNotices', () => {
  it('dates a badge by its first unlock and its current tier by the latest', () => {
    const dates = unlockDatesFromNotices([
      notice({ id: 'silver', at: 3000, title: 'silver', meta: { badge: 'storyteller', tier: 2 } }),
      notice({ id: 'bronze', at: 1000, title: 'bronze', meta: { badge: 'storyteller', tier: 1 } })
    ])

    expect(dates.get('storyteller')).toEqual({
      first: 1000,
      latest: 3000,
      tiers: { 1: 1000, 2: 3000 }
    })
  })

  it('keeps the earliest record of a tier when the log repeats itself', () => {
    // A re-announced tier (a fresh device baselining, a stat that dipped and
    // recovered) must not push "since" forward — they had it all along.
    const dates = unlockDatesFromNotices([
      notice({ id: 'again', at: 9000, title: 'again', meta: { badge: 'curator', tier: 1 } }),
      notice({ id: 'first', at: 2000, title: 'first', meta: { badge: 'curator', tier: 1 } })
    ])

    expect(dates.get('curator')?.first).toBe(2000)
    expect(dates.get('curator')?.tiers[1]).toBe(2000)
    // The badge was still touched later — that is what `latest` is for.
    expect(dates.get('curator')?.latest).toBe(9000)
  })

  it('carries prestige medals and ignores everything that is not an unlock', () => {
    const dates = unlockDatesFromNotices([
      notice({ id: 'r', at: 500, title: 'rare', meta: { badge: 'oracle', tier: 3, rare: true } }),
      notice({ id: 'tip', at: 700, title: 'tip', kind: 'tip', meta: { badge: 'storyteller', tier: 1 } })
    ])

    expect(dates.get('oracle')).toEqual({ first: 500, latest: 500, tiers: { 3: 500 } })
    // Badges with no unlock row are simply absent — the caller reads that as
    // "earned before the log", not as "not earned".
    expect(dates.has('storyteller')).toBe(false)
  })
})

describe('timelineDayKey / groupTimelineByDay', () => {
  it('buckets today and yesterday relative to now', () => {
    const now = new Date(2026, 6, 29, 15, 0, 0).getTime()
    const today = new Date(2026, 6, 29, 9, 0, 0).getTime()
    const yesterday = new Date(2026, 6, 28, 20, 0, 0).getTime()
    const earlier = new Date(2026, 6, 20, 12, 0, 0).getTime()

    expect(timelineDayKey(today, now)).toBe('today')
    expect(timelineDayKey(yesterday, now)).toBe('yesterday')
    expect(timelineDayKey(earlier, now)).toBe('2026-07-20')
  })

  it('groups newest-first entries into day sections', () => {
    const now = new Date(2026, 6, 29, 15, 0, 0).getTime()
    const groups = groupTimelineByDay(
      [
        {
          id: '1',
          at: new Date(2026, 6, 29, 10).getTime(),
          badgeId: 'a',
          icon: 'i-lucide-award',
          tier: 1
        },
        {
          id: '2',
          at: new Date(2026, 6, 28, 10).getTime(),
          badgeId: 'b',
          icon: 'i-lucide-award',
          tier: 2
        },
        {
          id: '3',
          at: new Date(2026, 6, 29, 8).getTime(),
          badgeId: 'c',
          icon: 'i-lucide-award',
          tier: 1
        }
      ],
      now
    )

    expect(groups.map((g) => g.key)).toEqual(['today', 'yesterday'])
    expect(groups[0]?.entries.map((e) => e.id)).toEqual(['1', '3'])
  })
})
