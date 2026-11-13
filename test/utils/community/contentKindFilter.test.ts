import { describe, it, expect } from 'vitest'
import {
  filterByContentKinds,
  matchesContentKind,
  quoteDisplay,
  quoteMaxChars
} from '~/utils/community/contentKindFilter'
import type { CommunityFeedItem } from '~/types/profileFeed'

function item(over: Partial<CommunityFeedItem> = {}): CommunityFeedItem {
  return {
    id: 'p1',
    profile_id: 'a',
    body: 'hello',
    kind: 'text',
    artifact: null,
    created_at: '2026-07-01T00:00:00Z',
    updated_at: '2026-07-01T00:00:00Z',
    like_count: 0,
    comment_count: 0,
    install_count: 0,
    author_username: 'u',
    author_display_name: null,
    author_avatar_url: null,
    author_country_code: null,
    author_accent_color: null,
    author_profile_theme: null,
    liked_by_viewer: false,
    following_author: false,
    media: [],
    ...over
  } as CommunityFeedItem
}

const imageMedia = [{
  id: 'm1',
  post_id: 'p1',
  profile_id: 'a',
  url: 'https://example.test/a.jpg',
  storage_path: 'x',
  media_type: 'image' as const,
  position: 0,
  created_at: '2026-07-01T00:00:00Z'
}]

const videoMedia = [{ ...imageMedia[0]!, id: 'm2', media_type: 'video' as const, url: 'https://example.test/a.mp4' }]

describe('matchesContentKind', () => {
  it('matches widgets / bots / agents by post kind', () => {
    expect(matchesContentKind(item({ kind: 'widget' }), 'widget')).toBe(true)
    expect(matchesContentKind(item({ kind: 'bot' }), 'bot')).toBe(true)
    expect(matchesContentKind(item({ kind: 'agent' }), 'agent')).toBe(true)
    expect(matchesContentKind(item({ kind: 'text' }), 'widget')).toBe(false)
  })

  it('matches videos by media type', () => {
    expect(matchesContentKind(item({ media: videoMedia }), 'video')).toBe(true)
    expect(matchesContentKind(item({ media: imageMedia }), 'video')).toBe(false)
  })

  it('Images includes both image media and text-only posts', () => {
    expect(matchesContentKind(item({ media: imageMedia }), 'image')).toBe(true)
    expect(matchesContentKind(item({ kind: 'text', media: [] }), 'image')).toBe(true)
    expect(matchesContentKind(item({ kind: 'widget', media: [] }), 'image')).toBe(false)
    expect(matchesContentKind(item({ kind: 'text', media: videoMedia }), 'image')).toBe(false)
  })
})

describe('filterByContentKinds', () => {
  const items = [
    item({ id: 't', kind: 'text' }),
    item({ id: 'w', kind: 'widget' }),
    item({ id: 'i', media: imageMedia }),
    item({ id: 'v', media: videoMedia })
  ]

  it('passes everything through when no kinds are selected', () => {
    expect(filterByContentKinds(items, []).map((i) => i.id)).toEqual(['t', 'w', 'i', 'v'])
  })

  it('ORs selected kinds', () => {
    expect(filterByContentKinds(items, ['widget', 'video']).map((i) => i.id)).toEqual(['w', 'v'])
    expect(filterByContentKinds(items, ['image']).map((i) => i.id)).toEqual(['t', 'i'])
  })
})

describe('quoteDisplay', () => {
  it('uses larger type for short copy and truncates long copy', () => {
    expect(quoteDisplay('Hi', 48).fontClass).toContain('text-2xl')
    expect(quoteDisplay('a'.repeat(200), 40).text.endsWith('…')).toBe(true)
    expect(quoteDisplay('a'.repeat(200), 40).text.length).toBeLessThanOrEqual(40)
  })

  it('sizes type by what the tile SHOWS per cell, not by the raw post length', () => {
    // A long post cut to a big tile's budget still reads large — it used to drop to
    // text-xs because the RAW body was long.
    const big = quoteDisplay('a'.repeat(2000), quoteMaxChars({ x: 3, y: 3 }), 9)
    expect(big.fontClass).not.toContain('text-xs')
    // The same excerpt crammed into one cell goes small.
    expect(quoteDisplay('a'.repeat(200), 40, 1).fontClass).toContain('text-xs')
    // Short copy on a 1×1 tile is big, but not 2xl-big (it has ~120px).
    expect(quoteDisplay('GM', 28, 1).fontClass).toContain('text-xl')
    expect(quoteDisplay('GM', 28, 4).fontClass).toContain('text-2xl')
  })

  it('scales the character budget with tile area', () => {
    expect(quoteMaxChars({ x: 1, y: 1 })).toBeLessThan(quoteMaxChars({ x: 3, y: 3 }))
  })
})
