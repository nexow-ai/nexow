// @vitest-environment node
//
// Pure-logic tests for the Hacker News connector: the Algolia hits → SocialPost
// feed mapper and the URL builder. No network — reads go through the shared
// open-HTTP proxy, covered in test/server/openHttp.test.ts.

import { describe, it, expect } from 'vitest'
import { mapHnHits, hnFeedUrl } from '~/connections/providers/hackernews'

const raw = {
  hits: [
    {
      objectID: '100',
      title: 'Show HN: A terminal dashboard',
      url: 'https://example.com/dash',
      author: 'pg',
      created_at_i: 1710057600,
      points: 256,
      num_comments: 42
    },
    {
      objectID: '200',
      title: 'Ask HN: Favorite paper?',
      author: 'dang',
      created_at: '2024-03-10T07:00:00.000Z'
    }
  ]
}

describe('mapHnHits', () => {
  it('maps hits to SocialPosts in the order returned', () => {
    const posts = mapHnHits(raw)
    expect(posts.map((p) => p.id)).toEqual(['100', '200'])
    expect(posts[0]).toMatchObject({
      provider: 'hackernews',
      author: 'pg',
      handle: 'pg',
      createdAt: 1710057600,
      url: 'https://news.ycombinator.com/item?id=100'
    })
  })

  it('joins title and external link in the text; title-only posts stay bare', () => {
    const [a, b] = mapHnHits(raw)
    expect(a!.text).toBe('Show HN: A terminal dashboard\nhttps://example.com/dash')
    expect(b!.text).toBe('Ask HN: Favorite paper?')
  })

  it('falls back to parsing created_at when created_at_i is absent', () => {
    const [, b] = mapHnHits(raw)
    expect(b!.createdAt).toBe(1710054000)
  })

  it('maps points/num_comments to metrics and omits metrics when absent', () => {
    const [a, b] = mapHnHits(raw)
    expect(a!.metrics).toEqual({ likes: 256, replies: 42 })
    expect(b!.metrics).toBeUndefined()
  })

  it('honours the limit and clamps it', () => {
    expect(mapHnHits(raw, { limit: 1 })).toHaveLength(1)
    expect(mapHnHits(raw, { limit: 0 })).toHaveLength(1)
  })

  it('tolerates a null / empty / partial response', () => {
    expect(mapHnHits(null)).toEqual([])
    expect(mapHnHits(undefined)).toEqual([])
    expect(mapHnHits({})).toEqual([])
    expect(mapHnHits({ hits: [{}] })).toEqual([])
  })
})

describe('hnFeedUrl', () => {
  it('builds a story search URL when a query is set', () => {
    expect(hnFeedUrl({ query: 'rust async', limit: 10 })).toBe(
      'https://hn.algolia.com/api/v1/search?query=rust%20async&tags=story&hitsPerPage=10'
    )
  })

  it("builds a user's submissions URL from a channel (leading @ stripped)", () => {
    expect(hnFeedUrl({ channel: '@pg', limit: 5 })).toBe(
      'https://hn.algolia.com/api/v1/search_by_date?tags=story,author_pg&hitsPerPage=5'
    )
  })

  it('defaults to the front page', () => {
    expect(hnFeedUrl({})).toBe('https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=25')
  })

  it('clamps the limit to [1, 100]', () => {
    expect(hnFeedUrl({ limit: 999 })).toContain('hitsPerPage=100')
    expect(hnFeedUrl({ limit: -3 })).toContain('hitsPerPage=1')
  })
})
