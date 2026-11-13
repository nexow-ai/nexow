// Discover's one filter: Only widgets, plus the category a widget was filed under
// at publish time. The server applies it (community_feed p_kind / p_category); this
// is the same rule in the browser, for live arrivals and the pre-0202 fallback.
import { describe, it, expect } from 'vitest'
import {
  NO_FEED_FILTER,
  feedFilterFromQuery,
  filterByFeedFilter,
  isFeedFilterActive,
  matchesFeedFilter,
  postCategory,
  sameFeedFilter,
  showsWidgetsOnly
} from '~/utils/community/feedFilter'
import { quoteDisplay } from '~/utils/community/postVisual'
import type { CommunityFeedItem, PostArtifact } from '~/types/profileFeed'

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

function widget(id: string, category?: string): CommunityFeedItem {
  return item({
    id,
    kind: 'widget',
    artifact: { kind: 'widget', title: id, versions: [], activeVersionId: null, ...(category ? { category } : {}) } as PostArtifact
  })
}

describe('matchesFeedFilter', () => {
  it('lets everything through with no filter', () => {
    expect(isFeedFilterActive(NO_FEED_FILTER)).toBe(false)
    expect(matchesFeedFilter(item({ kind: 'text' }), NO_FEED_FILTER)).toBe(true)
    expect(matchesFeedFilter(widget('w'), NO_FEED_FILTER)).toBe(true)
  })

  it('Only widgets keeps widget posts and nothing else', () => {
    const f = { widgetsOnly: true, category: null }
    expect(matchesFeedFilter(widget('w'), f)).toBe(true)
    expect(matchesFeedFilter(item({ kind: 'text' }), f)).toBe(false)
    expect(matchesFeedFilter(item({ kind: 'link' }), f)).toBe(false)
  })

  it('a category implies widgets and matches the folded slug', () => {
    const f = { widgetsOnly: false, category: 'fun' as const }
    expect(showsWidgetsOnly(f)).toBe(true)
    expect(matchesFeedFilter(widget('a', 'fun'), f)).toBe(true)
    // A starter template's legacy slug lands under its catalogue chip.
    expect(matchesFeedFilter(widget('b', 'games'), f)).toBe(true)
    expect(matchesFeedFilter(widget('c', 'markets'), f)).toBe(false)
    expect(matchesFeedFilter(item({ kind: 'text' }), f)).toBe(false)
  })

  it('a widget with no category is filed under other', () => {
    expect(postCategory(widget('x'))).toBe('other')
    expect(postCategory(item({ kind: 'text' }))).toBeNull()
  })
})

describe('filterByFeedFilter', () => {
  const items = [item({ id: 't', kind: 'text' }), widget('w', 'trading'), widget('n', 'news')]

  it('passes the list through untouched with no filter', () => {
    expect(filterByFeedFilter(items, NO_FEED_FILTER)).toBe(items)
  })

  it('narrows to widgets, then to one category', () => {
    expect(filterByFeedFilter(items, { widgetsOnly: true, category: null }).map((i) => i.id)).toEqual(['w', 'n'])
    expect(filterByFeedFilter(items, { widgetsOnly: true, category: 'news' }).map((i) => i.id)).toEqual(['n'])
  })
})

describe('feedFilterFromQuery', () => {
  it('maps the retired shelves onto today\'s filter', () => {
    expect(feedFilterFromQuery('widget', undefined)).toEqual({ widgetsOnly: true, category: null })
    expect(feedFilterFromQuery('image', undefined)).toEqual(NO_FEED_FILTER)
    expect(feedFilterFromQuery('video', undefined)).toEqual(NO_FEED_FILTER)
    expect(feedFilterFromQuery('feed', undefined)).toEqual(NO_FEED_FILTER)
  })

  it('opens a category link, and ignores one that is not a catalogue slug', () => {
    expect(feedFilterFromQuery(undefined, 'Markets')).toEqual({ widgetsOnly: true, category: 'markets' })
    expect(feedFilterFromQuery(undefined, 'nope')).toEqual(NO_FEED_FILTER)
  })

  it('compares filters by value', () => {
    expect(sameFeedFilter({ widgetsOnly: true, category: null }, { widgetsOnly: true, category: null })).toBe(true)
    expect(sameFeedFilter({ widgetsOnly: true, category: null }, { widgetsOnly: true, category: 'fun' })).toBe(false)
  })
})

describe('quoteDisplay', () => {
  it('uses larger type for short copy and truncates long copy', () => {
    expect(quoteDisplay('Hi', 48).fontClass).toContain('text-2xl')
    expect(quoteDisplay('a'.repeat(200), 40).text.endsWith('…')).toBe(true)
    expect(quoteDisplay('a'.repeat(200), 40).text.length).toBeLessThanOrEqual(40)
  })

  it('sizes type by what the card SHOWS per cell, not by the raw post length', () => {
    const big = quoteDisplay('a'.repeat(2000), 270, 9)
    expect(big.fontClass).not.toContain('text-xs')
    expect(quoteDisplay('a'.repeat(200), 40, 1).fontClass).toContain('text-xs')
    expect(quoteDisplay('GM', 28, 1).fontClass).toContain('text-xl')
    expect(quoteDisplay('GM', 28, 4).fontClass).toContain('text-2xl')
  })
})
