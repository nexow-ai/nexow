// @vitest-environment node
//
// Pure-logic tests for the Reddit connector: the listing → SocialPost feed
// mapper and the request builder. No network — the proxy round-trip (OAuth
// token exchange + path allow-list) is covered in test/server/reddit.post.test.ts.

import { describe, it, expect } from 'vitest'
import { mapRedditPosts, normalizeSubreddit, redditFeedRequest } from '~/connections/providers/reddit'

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

describe('redditFeedRequest', () => {
  it('builds a site-wide search request when a query is set', () => {
    expect(redditFeedRequest({ query: 'nvidia earnings', limit: 10 })).toEqual({
      path: '/search',
      params: { q: 'nvidia earnings', limit: 10, sort: 'new', type: 'link' }
    })
  })

  it('builds the subreddit hot listing from a channel, defaulting to r/popular', () => {
    expect(redditFeedRequest({ channel: 'r/wallstreetbets', limit: 5 })).toEqual({
      path: '/r/wallstreetbets/hot',
      params: { limit: 5 }
    })
    expect(redditFeedRequest({})).toEqual({ path: '/r/popular/hot', params: { limit: 25 } })
  })

  it('clamps the limit to [1, 100]', () => {
    expect(redditFeedRequest({ limit: 999 }).params.limit).toBe(100)
    expect(redditFeedRequest({ limit: 0 }).params.limit).toBe(1)
  })

  it('only ever addresses read-only listing paths the proxy allow-lists', () => {
    for (const req of [
      redditFeedRequest({}),
      redditFeedRequest({ channel: 'stocks' }),
      redditFeedRequest({ query: 'x' })
    ]) {
      expect(req.path.startsWith('/r/') || req.path.startsWith('/search')).toBe(true)
      expect(req.path).not.toContain('..')
    }
  })
})
