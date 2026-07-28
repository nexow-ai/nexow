// @vitest-environment node
//
// Pure-logic tests for the Reddit connector: the listing → SocialPost feed
// mapper and the URL builder. No network — reads go through the shared
// open-HTTP proxy, covered in test/server/openHttp.test.ts.

import { describe, it, expect } from 'vitest'
import { mapRedditPosts, normalizeSubreddit, redditFeedUrl } from '~/connections/providers/reddit'

const listing = {
  data: {
    children: [
      {
        data: {
          id: 'abc',
          title: 'GME to the moon',
          selftext: 'diamond hands',
          author: 'deepvalue',
          subreddit: 'wallstreetbets',
          permalink: '/r/wallstreetbets/comments/abc/gme/',
          created_utc: 1710057600,
          ups: 420,
          num_comments: 69,
          thumbnail: 'https://b.thumbs.redditmedia.com/x.jpg'
        }
      },
      {
        data: {
          id: 'def',
          title: 'Link post',
          author: 'lurker',
          subreddit: 'stocks',
          permalink: '/r/stocks/comments/def/link/',
          created_utc: 1710054000,
          thumbnail: 'self'
        }
      }
    ]
  }
}

describe('mapRedditPosts', () => {
  it('maps listing children to SocialPosts in the order returned', () => {
    const posts = mapRedditPosts(listing)
    expect(posts.map((p) => p.id)).toEqual(['abc', 'def'])
    expect(posts[0]).toMatchObject({
      provider: 'reddit',
      author: 'deepvalue',
      handle: 'deepvalue',
      channel: 'r/wallstreetbets',
      createdAt: 1710057600,
      url: 'https://www.reddit.com/r/wallstreetbets/comments/abc/gme/'
    })
  })

  it('joins title and selftext, and keeps a title-only post to the title', () => {
    const [a, b] = mapRedditPosts(listing)
    expect(a!.text).toBe('GME to the moon\n\ndiamond hands')
    expect(b!.text).toBe('Link post')
  })

  it('maps ups/num_comments to metrics and omits metrics when absent', () => {
    const [a, b] = mapRedditPosts(listing)
    expect(a!.metrics).toEqual({ likes: 420, replies: 69 })
    expect(b!.metrics).toBeUndefined()
  })

  it('keeps only a real https thumbnail as media (placeholders like "self" are dropped)', () => {
    const [a, b] = mapRedditPosts(listing)
    expect(a!.media).toEqual(['https://b.thumbs.redditmedia.com/x.jpg'])
    expect(b!.media).toBeUndefined()
  })

  it('honours the limit and clamps it', () => {
    expect(mapRedditPosts(listing, { limit: 1 })).toHaveLength(1)
    expect(mapRedditPosts(listing, { limit: 0 })).toHaveLength(1)
  })

  it('tolerates a null / empty / partial response', () => {
    expect(mapRedditPosts(null)).toEqual([])
    expect(mapRedditPosts(undefined)).toEqual([])
    expect(mapRedditPosts({})).toEqual([])
    expect(mapRedditPosts({ data: {} })).toEqual([])
    expect(mapRedditPosts({ data: { children: [{}] } })).toEqual([])
  })
})

describe('normalizeSubreddit', () => {
  it('strips r/, /r/ and @ prefixes plus whitespace', () => {
    expect(normalizeSubreddit(' r/wallstreetbets ')).toBe('wallstreetbets')
    expect(normalizeSubreddit('/r/stocks')).toBe('stocks')
    expect(normalizeSubreddit('@finance')).toBe('finance')
    expect(normalizeSubreddit('crypto')).toBe('crypto')
    expect(normalizeSubreddit(undefined)).toBe('')
  })
})

describe('redditFeedUrl', () => {
  it('builds a site-wide search URL when a query is set', () => {
    expect(redditFeedUrl({ query: 'nvidia earnings', limit: 10 })).toBe(
      'https://www.reddit.com/search.json?q=nvidia%20earnings&limit=10&sort=new&raw_json=1'
    )
  })

  it('builds the subreddit hot listing from a channel, defaulting to r/popular', () => {
    expect(redditFeedUrl({ channel: 'r/wallstreetbets', limit: 5 })).toBe(
      'https://www.reddit.com/r/wallstreetbets/hot.json?limit=5&raw_json=1'
    )
    expect(redditFeedUrl({})).toBe('https://www.reddit.com/r/popular/hot.json?limit=25&raw_json=1')
  })

  it('clamps the limit to [1, 100]', () => {
    expect(redditFeedUrl({ limit: 999 })).toContain('limit=100')
    expect(redditFeedUrl({ limit: 0 })).toContain('limit=1&')
  })
})
