// @vitest-environment node
//
// The durable platform-notice log behind Account → Notices, on its IndexedDB
// (privacy-mode) driver. What's pinned here is what the achievements chart depends
// on: rows keep their kind/source/meta, read newest-first, sanitize what jsonb can't
// carry, and prune oldest-first at the cap so the history has a bounded size but a
// stable tail.
import { describe, it, expect, vi, afterEach } from 'vitest'
import {
  addNoticeEvent,
  clearNoticeEvents,
  getNoticeEvents,
  isNoticeEvent,
  putNoticeEvents,
  MAX_NOTICE_EVENTS,
  NOTICE_KINDS,
  type NoticeEvent,
  type NoticeInput
} from '~/account/noticeDb'

const base = (over: Partial<NoticeInput> = {}): NoticeInput => ({
  level: 'info',
  kind: 'system',
  source: 'app',
  title: 'Something happened',
  ...over
})

afterEach(async () => {
  vi.restoreAllMocks()
  await clearNoticeEvents()
})

describe('noticeDb', () => {
  it('persists a notice with a generated id + timestamp and reads it back whole', async () => {
    const event = await addNoticeEvent(base({
      level: 'success',
      kind: 'achievement',
      source: 'reputation',
      title: 'Badge unlocked',
      description: 'Silver · Architect',
      meta: { badge: 'architect', tier: 2, legendary: false }
    }))
    expect(event.id).toBeTruthy()
    expect(event.at).toBeGreaterThan(0)

    const events = await getNoticeEvents()
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      level: 'success',
      kind: 'achievement',
      source: 'reputation',
      title: 'Badge unlocked',
      description: 'Silver · Architect',
      meta: { badge: 'architect', tier: 2, legendary: false }
    })
  })

  it('returns notices newest first and honors the limit', async () => {
    // Pin Date.now (NOT fake timers — those freeze fake-indexeddb's event loop).
    const now = vi.spyOn(Date, 'now')
    now.mockReturnValue(1_700_000_000_000)
    await addNoticeEvent(base({ title: 'oldest' }))
    now.mockReturnValue(1_700_000_001_000)
    await addNoticeEvent(base({ title: 'middle' }))
    now.mockReturnValue(1_700_000_002_000)
    await addNoticeEvent(base({ title: 'newest' }))

    expect((await getNoticeEvents()).map((e) => e.title)).toEqual(['newest', 'middle', 'oldest'])
    expect((await getNoticeEvents(2)).map((e) => e.title)).toEqual(['newest', 'middle'])
  })

  it('drops meta values jsonb cannot carry losslessly', async () => {
    const event = await addNoticeEvent(base({
      meta: {
        keptString: 'yes',
        keptNumber: 7,
        keptBool: true,
        // Not scalars / not finite — these must not reach the column.
        nan: Number.NaN as unknown as number,
        infinite: Number.POSITIVE_INFINITY as unknown as number,
        nested: { a: 1 } as unknown as string
      }
    }))
    expect(event.meta).toEqual({ keptString: 'yes', keptNumber: 7, keptBool: true })
  })

  it('omits meta entirely when nothing survives sanitizing', async () => {
    const event = await addNoticeEvent(base({ meta: { nested: { a: 1 } as unknown as string } }))
    expect('meta' in event).toBe(false)
  })

  it('caps the title and description at write time', async () => {
    const event = await addNoticeEvent(base({
      title: 'x'.repeat(250),
      description: 'y'.repeat(600)
    }))
    expect(event.title).toHaveLength(201) // 200 chars + ellipsis
    expect(event.title.endsWith('…')).toBe(true)
    expect(event.description).toHaveLength(501)
  })

  it('prunes oldest-first past the cap', async () => {
    const now = vi.spyOn(Date, 'now')
    // Seed the store right at the cap through the import path (ids + times kept),
    // then let one more write push it over.
    const seeded: NoticeEvent[] = Array.from({ length: MAX_NOTICE_EVENTS }, (_, i) => ({
      id: `seed-${i}`,
      at: 1_000_000 + i,
      level: 'info',
      kind: 'system',
      source: 'app',
      title: `seed ${i}`
    }))
    await putNoticeEvents(seeded)
    expect(await getNoticeEvents()).toHaveLength(MAX_NOTICE_EVENTS)

    now.mockReturnValue(2_000_000)
    await addNoticeEvent(base({ title: 'newest' }))

    const events = await getNoticeEvents()
    expect(events).toHaveLength(MAX_NOTICE_EVENTS)
    expect(events[0]!.title).toBe('newest')
    // The single oldest row went, and only that one.
    expect(events.some((e) => e.id === 'seed-0')).toBe(false)
    expect(events.some((e) => e.id === 'seed-1')).toBe(true)
  })

  it('hard-caps reads at MAX_NOTICE_EVENTS even when the caller asks for more', async () => {
    // putNoticeEvents does not prune, so the store can briefly hold more than the
    // ceiling — the read path must still match cloudDb (never return past MAX).
    const overfilled: NoticeEvent[] = Array.from({ length: MAX_NOTICE_EVENTS + 50 }, (_, i) => ({
      id: `over-${i}`,
      at: 1_000_000 + i,
      level: 'info',
      kind: 'system',
      source: 'app',
      title: `over ${i}`
    }))
    await putNoticeEvents(overfilled)

    expect(await getNoticeEvents()).toHaveLength(MAX_NOTICE_EVENTS)
    expect(await getNoticeEvents(MAX_NOTICE_EVENTS * 2)).toHaveLength(MAX_NOTICE_EVENTS)
    // Newest first — the oldest 50 are the ones dropped by the read cap.
    const events = await getNoticeEvents()
    expect(events[0]!.id).toBe(`over-${MAX_NOTICE_EVENTS + 49}`)
    expect(events.at(-1)!.id).toBe('over-50')
  })

  it('keeps ids and timestamps on import, so a migration cannot re-date history', async () => {
    const rows: NoticeEvent[] = [
      { id: 'legacy-1', at: 1_500_000, level: 'error', kind: 'error', source: 'app', title: 'Save failed' },
      { id: 'legacy-2', at: 1_600_000, level: 'info', kind: 'tip', source: 'tips', title: 'Try groups' }
    ]
    await putNoticeEvents(rows)
    expect(await getNoticeEvents()).toEqual([rows[1], rows[0]])

    // Re-importing the same rows is idempotent (same ids overwrite, never duplicate).
    await putNoticeEvents(rows)
    expect(await getNoticeEvents()).toHaveLength(2)
  })

  it('clears the whole history', async () => {
    await addNoticeEvent(base())
    await clearNoticeEvents()
    expect(await getNoticeEvents()).toEqual([])
  })
})

describe('isNoticeEvent', () => {
  it('accepts a row whose kind this build does not know (forward compat)', () => {
    expect(isNoticeEvent({ id: 'a', at: 1, level: 'info', kind: 'from-the-future', source: 'x', title: 't' })).toBe(true)
  })

  it('rejects rows missing what every consumer reads', () => {
    expect(isNoticeEvent(null)).toBe(false)
    expect(isNoticeEvent({ id: 'a', at: 1, level: 'info' })).toBe(false)
    expect(isNoticeEvent({ id: 'a', level: 'info', title: 't' })).toBe(false)
    // title+level alone are not enough — kind and source drive the Notices chart.
    expect(isNoticeEvent({ id: 'a', at: 1, level: 'info', title: 't' })).toBe(false)
    expect(isNoticeEvent({ id: 'a', at: 1, level: 'info', kind: 'system', title: 't' })).toBe(false)
  })
})

describe('NOTICE_KINDS', () => {
  it('is the vocabulary the UI renders — a new kind must be added to both', () => {
    // The Notices tab keys its palette/icons off this list; the assertion is here so
    // adding a kind fails loudly instead of rendering an uncoloured column.
    expect([...NOTICE_KINDS].sort()).toEqual(
      ['achievement', 'alert', 'error', 'promo', 'system', 'tip']
    )
  })
})
