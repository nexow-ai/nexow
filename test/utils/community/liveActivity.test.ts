// @vitest-environment node
//
// The Community live stream's wire format and the rules around it: what a
// broadcast must look like to be believed, how counts are ordered (by revision,
// not by arrival, and never "upwards only" — an unlike goes down), and the
// budgets that keep a busy feed from fizzing.

import { describe, it, expect } from 'vitest'
import {
  activeActors,
  addPending,
  applyCountsIfNewer,
  countsRevOf,
  createAnimationGate,
  isReactionEmoji,
  parseLiveEvent,
  pendingAuthors,
  prunePending,
  pushRecent,
  reactionCountsMap,
  type CountedPost,
  type LiveEvent
} from '~/utils/community/liveActivity'

const P = '11111111-1111-4111-8111-111111111111'
const A = '22222222-2222-4222-8222-222222222222'
const C = '33333333-3333-4333-8333-333333333333'

function payload(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    v: 1,
    t: 'react',
    p: P,
    a: A,
    at: 1_700_000_000_000,
    e: '🔥',
    n: { rev: 3, like: 2, comment: 1, view: 9, install: 0, rt: 4, rc: { '🔥': 3, '👍': 1 } },
    ...over
  }
}

describe('parseLiveEvent', () => {
  it('reads a well-formed reaction', () => {
    const event = parseLiveEvent(payload())!
    expect(event).toMatchObject({ type: 'react', postId: P, actorId: A, emoji: '🔥' })
    expect(event.counts).toEqual({ rev: 3, like: 2, comment: 1, view: 9, install: 0, rt: 4, rc: { '🔥': 3, '👍': 1 } })
  })

  it('drops anything from another wire version, an unknown type, or bad ids', () => {
    expect(parseLiveEvent(payload({ v: 2 }))).toBeNull()
    expect(parseLiveEvent(payload({ t: 'shout' }))).toBeNull()
    expect(parseLiveEvent(payload({ p: 'not-a-uuid' }))).toBeNull()
    expect(parseLiveEvent(payload({ a: 42 }))).toBeNull()
    expect(parseLiveEvent(null)).toBeNull()
    expect(parseLiveEvent([payload()])).toBeNull()
  })

  it('requires a full counter snapshot — a partial one would be applied as zeros', () => {
    expect(parseLiveEvent(payload({ n: { rev: 1, like: 1 } }))).toBeNull()
    expect(parseLiveEvent(payload({ n: { rev: -1, like: 0, comment: 0, view: 0, install: 0, rt: 0, rc: {} } }))).toBeNull()
  })

  it('refuses a "reaction" that is really a message', () => {
    expect(parseLiveEvent(payload({ e: 'lol' }))).toBeNull()
    expect(parseLiveEvent(payload({ e: '🔥🔥' }))).toBeNull()
    expect(parseLiveEvent(payload({ e: undefined }))).toBeNull()
  })

  it('drops non-emoji keys from the reaction totals rather than the whole event', () => {
    const event = parseLiveEvent(payload({ n: { rev: 1, like: 0, comment: 0, view: 0, install: 0, rt: 2, rc: { '🔥': 1, spam: 9 } } }))!
    expect(event.counts.rc).toEqual({ '🔥': 1 })
  })

  it('needs the comment id on comment events, and accepts a null body on edits', () => {
    expect(parseLiveEvent(payload({ t: 'uncomment', e: undefined }))).toBeNull()
    expect(parseLiveEvent(payload({ t: 'uncomment', e: undefined, c: C }))!.commentId).toBe(C)
    expect(parseLiveEvent(payload({ t: 'edit', e: undefined, b: null }))!.body).toBeNull()
    expect(parseLiveEvent(payload({ t: 'edit', e: undefined, b: 'fixed' }))!.body).toBe('fixed')
  })

  it('orders media rows by position and rejects rows for another post', () => {
    const rows = [
      { id: C, post_id: P, url: 'https://x/b.jpg', media_type: 'image', position: 1 },
      { id: A, post_id: P, url: 'https://x/a.jpg', media_type: 'image', position: 0 }
    ]
    const event = parseLiveEvent(payload({ t: 'media', e: undefined, m: rows }))!
    expect(event.media!.map((m) => m.url)).toEqual(['https://x/a.jpg', 'https://x/b.jpg'])
    expect(parseLiveEvent(payload({ t: 'media', e: undefined, m: [{ ...rows[0], post_id: A }] }))).toBeNull()
  })
})

describe('isReactionEmoji', () => {
  it('takes one emoji, including keycaps, flags and ZWJ sequences', () => {
    for (const emoji of ['🔥', '❤️', '1️⃣', '🇪🇸', '👩‍💻', '👍🏽']) expect(isReactionEmoji(emoji)).toBe(true)
  })

  it('rejects letters, whitespace, and more than one grapheme', () => {
    for (const bad of ['a', 'lol', ' ', '🔥 ', '🔥🔥', '', 'x'.repeat(30)]) expect(isReactionEmoji(bad)).toBe(false)
  })
})

describe('applyCountsIfNewer', () => {
  function post(over: Partial<CountedPost> = {}): CountedPost {
    return { like_count: 1, comment_count: 1, view_count: 1, install_count: 0, counts_rev: 5, ...over }
  }
  const counts = (rev: number, like: number) => ({ rev, like, comment: 2, view: 3, install: 4, rt: 1, rc: { '🔥': 1 } })

  it('writes a newer snapshot, including a count that went DOWN', () => {
    const p = post({ like_count: 10 })
    expect(applyCountsIfNewer(p, counts(6, 9))).toBe(true)
    expect(p).toMatchObject({ like_count: 9, comment_count: 2, view_count: 3, install_count: 4, reaction_total: 1, counts_rev: 6 })
    expect(p.reaction_counts).toEqual({ '🔥': 1 })
  })

  it('ignores a snapshot that is not newer than the one on screen', () => {
    const p = post()
    expect(applyCountsIfNewer(p, counts(5, 99))).toBe(false)
    expect(applyCountsIfNewer(p, counts(4, 99))).toBe(false)
    expect(p.like_count).toBe(1)
  })

  it('treats a row without a revision (un-migrated) as older than anything', () => {
    const p = post({ counts_rev: undefined })
    expect(countsRevOf(p)).toBe(-1)
    expect(applyCountsIfNewer(p, counts(0, 7))).toBe(true)
    expect(p.like_count).toBe(7)
  })
})

describe('reactionCountsMap', () => {
  it('keeps positive counts and ignores junk', () => {
    expect([...reactionCountsMap({ '🔥': 2, '👍': 0, x: 'y' })]).toEqual([['🔥', 2]])
    expect(reactionCountsMap(null).size).toBe(0)
    expect(reactionCountsMap([1, 2]).size).toBe(0)
  })
})

describe('createAnimationGate', () => {
  it('caps bursts per post per second and recovers once the second passes', () => {
    const allow = createAnimationGate({ perPostPerSec: 2, globalPerSec: 100 })
    expect([allow('a', 0), allow('a', 10), allow('a', 20)]).toEqual([true, true, false])
    expect(allow('a', 1500)).toBe(true)
  })

  it('caps the whole page too, so a busy feed cannot fizz everywhere at once', () => {
    const allow = createAnimationGate({ perPostPerSec: 5, globalPerSec: 3 })
    expect([allow('a', 0), allow('b', 0), allow('c', 0), allow('d', 0)]).toEqual([true, true, true, false])
  })
})

describe('pending posts', () => {
  it('keeps newest first, dedupes by id, and caps the list', () => {
    let list = addPending([], { id: '1', authorId: 'x', at: 1 })
    list = addPending(list, { id: '2', authorId: 'y', at: 2 })
    list = addPending(list, { id: '1', authorId: 'x', at: 3 })
    expect(list.map((p) => p.id)).toEqual(['2', '1'])
    expect(addPending(list, { id: '3', authorId: 'z', at: 4 }, 2).map((p) => p.id)).toEqual(['3', '2'])
  })

  it('prunes what already arrived, keeping the same array when nothing changes', () => {
    const list = [{ id: '1', authorId: 'x', at: 1 }, { id: '2', authorId: 'y', at: 2 }]
    expect(prunePending(list, (id) => id === '1').map((p) => p.id)).toEqual(['2'])
    expect(prunePending(list, () => false)).toBe(list)
  })

  it('shows each author once on the pill', () => {
    const list = [
      { id: '1', authorId: 'x', at: 1 },
      { id: '2', authorId: 'x', at: 2 },
      { id: '3', authorId: 'y', at: 3 }
    ]
    expect(pendingAuthors(list)).toEqual(['x', 'y'])
  })
})

describe('activeActors', () => {
  const event = (actorId: string, at: number, type: LiveEvent['type'] = 'like'): LiveEvent =>
    ({ type, postId: P, actorId, at, counts: { rev: 0, like: 0, comment: 0, view: 0, install: 0, rt: 0, rc: {} } })

  it('lists recent people once, skipping noise (unlikes), stale events and the viewer', () => {
    const now = 10 * 60_000
    const recent = [
      event('me', now - 1000),
      event('ana', now - 2000),
      event('bo', now - 3000, 'unlike'),
      event('ana', now - 4000, 'react'),
      event('cy', now - 9 * 60_000)
    ]
    expect(activeActors(recent, now, 5 * 60_000, 3, 'me')).toEqual(['ana'])
  })

  it('pushRecent keeps a bounded newest-first buffer', () => {
    let buf: number[] = []
    for (let i = 0; i < 5; i++) buf = pushRecent(buf, i, 3)
    expect(buf).toEqual([4, 3, 2])
  })
})
