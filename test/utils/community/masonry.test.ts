// The Discover mosaic's masonry: card boxes have a FIXED aspect chosen from the post
// (so nothing jumps while images load), and shortest-column placement is
// PREFIX-STABLE (a page appended at the bottom never reshuffles the cards above).
import { describe, it, expect } from 'vitest'
import { cardAspect, cardHeight, placeColumns } from '~/utils/community/masonry'
import type { CommunityFeedItem, ProfileFeedMedia } from '~/types/profileFeed'

function post(over: Partial<CommunityFeedItem> = {}): CommunityFeedItem {
  return {
    id: 'p1',
    kind: 'text',
    body: 'hello',
    media: [],
    artifact: null,
    ...over
  } as CommunityFeedItem
}

function media(type: 'image' | 'video'): ProfileFeedMedia[] {
  return [{
    id: 'm',
    post_id: 'p',
    profile_id: 'a',
    url: 'https://example.test/x',
    storage_path: 'x',
    media_type: type,
    position: 0,
    created_at: '2026-11-13T00:00:00Z'
  }]
}

describe('cardAspect', () => {
  it('is decided by the post alone — the same post always gets the same box', () => {
    const photo = post({ id: 'abc', media: media('image') })
    expect(cardAspect(photo)).toBe(cardAspect({ ...photo }))
    expect([4 / 5, 1, 3 / 4]).toContain(cardAspect(photo))
  })

  it('gives each kind its own shape', () => {
    expect(cardAspect(post({ media: media('video') }))).toBe(4 / 5)
    expect(cardAspect(post({ kind: 'widget' }))).toBe(4 / 3)
    expect(cardAspect(post({ kind: 'link', artifact: { thumbnailUrl: 'https://x/y.jpg' } as never }))).toBe(16 / 9)
    expect(cardAspect(post({ kind: 'link', artifact: {} as never }))).toBe(1)
    expect(cardAspect(post({ body: 'short' }))).toBe(1)
    expect(cardAspect(post({ body: 'x'.repeat(200) }))).toBe(4 / 5)
  })

  it('varies photo boxes across posts so a run of photos is not one height', () => {
    const aspects = new Set(Array.from({ length: 30 }, (_, i) => cardAspect(post({ id: `p${i}`, media: media('image') }))))
    expect(aspects.size).toBeGreaterThan(1)
  })
})

describe('placeColumns', () => {
  it('deals into the shortest column, ties to the left', () => {
    const cols = placeColumns([3, 1, 1, 1], 2, (h) => h)
    expect(cols).toEqual([[3], [1, 1, 1]])
  })

  it('is prefix-stable: appending items never moves the ones already placed', () => {
    const items = Array.from({ length: 40 }, (_, i) => post({ id: `p${i}`, body: 'x'.repeat((i * 37) % 200), media: i % 3 ? [] : media('image') }))
    const first = placeColumns(items.slice(0, 20), 3, cardHeight)
    const more = placeColumns(items, 3, cardHeight)
    first.forEach((column, c) => {
      expect(more[c]!.slice(0, column.length).map((p) => p.id)).toEqual(column.map((p) => p.id))
    })
  })

  it('always returns the requested number of columns (at least one)', () => {
    expect(placeColumns([], 4, () => 1)).toHaveLength(4)
    expect(placeColumns([1, 2], 0, (h) => h)).toEqual([[1, 2]])
  })
})
