// @vitest-environment node
//
// Pure-logic tests for the Bluesky connector: the AppView responses →
// SocialPost feed mapper (both the searchPosts and getFeed/getAuthorFeed
// shapes), actor normalization, and the URL builder. No network — reads go
// through the shared open-HTTP proxy, covered in test/server/openHttp.test.ts.

import { describe, it, expect } from 'vitest'
import { bluesky, mapBlueskyPosts, normalizeBskyActor, blueskyFeedUrl } from '~/connections/providers/bluesky'

const post = {
  uri: 'at://did:plc:abc/app.bsky.feed.post/3k44deefh2b2v',
  author: { did: 'did:plc:abc', handle: 'ada.bsky.social', displayName: 'Ada' },
  record: { text: 'hello sky', createdAt: '2024-03-10T08:00:00.000Z' },
  likeCount: 7,
  replyCount: 2,
  repostCount: 1,
  embed: { images: [{ thumb: 'https://cdn.bsky.app/t.jpg', fullsize: 'https://cdn.bsky.app/f.jpg' }] }
}

const bare = {
  uri: 'at://did:plc:def/app.bsky.feed.post/xyz',
  author: { handle: 'grace.bsky.social' },
  record: { text: 'second' }
}

describe('mapBlueskyPosts', () => {
  it('maps the searchPosts shape ({ posts }) to SocialPosts', () => {
    const posts = mapBlueskyPosts({ posts: [post, bare] })
    expect(posts.map((p) => p.id)).toEqual([post.uri, bare.uri])
    expect(posts[0]).toMatchObject({
      provider: 'bluesky',
      author: 'Ada',
      handle: 'ada.bsky.social',
      text: 'hello sky',
      createdAt: 1710057600,
      url: 'https://bsky.app/profile/ada.bsky.social/post/3k44deefh2b2v'
    })
  })

  it('maps the getFeed/getAuthorFeed shape ({ feed: [{ post }] }) identically', () => {
    const posts = mapBlueskyPosts({ feed: [{ post }, {}, { post: bare }] })
    expect(posts.map((p) => p.id)).toEqual([post.uri, bare.uri])
  })

  it('maps like/reply/repost counts to metrics and omits metrics when absent', () => {
    const [a, b] = mapBlueskyPosts({ posts: [post, bare] })
    expect(a!.metrics).toEqual({ likes: 7, replies: 2, reposts: 1 })
    expect(b!.metrics).toBeUndefined()
  })

  it('prefers the embed thumbnail as media', () => {
    const [a, b] = mapBlueskyPosts({ posts: [post, bare] })
    expect(a!.media).toEqual(['https://cdn.bsky.app/t.jpg'])
    expect(b!.media).toBeUndefined()
  })

  it('falls back to the handle as author and 0 for a missing createdAt', () => {
    const [, b] = mapBlueskyPosts({ posts: [post, bare] })
    expect(b).toMatchObject({ author: 'grace.bsky.social', createdAt: 0 })
  })

  it('honours the limit and clamps it', () => {
    expect(mapBlueskyPosts({ posts: [post, bare] }, { limit: 1 })).toHaveLength(1)
    expect(mapBlueskyPosts({ posts: [post, bare] }, { limit: 0 })).toHaveLength(1)
  })

  it('tolerates a null / empty / partial response', () => {
    expect(mapBlueskyPosts(null)).toEqual([])
    expect(mapBlueskyPosts(undefined)).toEqual([])
    expect(mapBlueskyPosts({})).toEqual([])
    expect(mapBlueskyPosts({ posts: [{}] })).toEqual([])
  })
})

describe('normalizeBskyActor', () => {
  it('strips @, keeps DIDs and full handles, and defaults bare names onto .bsky.social', () => {
    expect(normalizeBskyActor('@ada.bsky.social')).toBe('ada.bsky.social')
    expect(normalizeBskyActor('did:plc:abc')).toBe('did:plc:abc')
    expect(normalizeBskyActor('ada')).toBe('ada.bsky.social')
    expect(normalizeBskyActor('nexow.ai')).toBe('nexow.ai')
    expect(normalizeBskyActor(undefined)).toBe('')
  })
})

describe('blueskyFeedUrl', () => {
  // Keyword search is deliberately absent: the public AppView serves
  // app.bsky.feed.searchPosts to authenticated clients only (403 otherwise), so
  // the adapter refuses a `query` up front rather than proxying a doomed call.
  it('never builds a searchPosts URL', () => {
    expect(blueskyFeedUrl({})).not.toContain('searchPosts')
    expect(blueskyFeedUrl({ channel: 'ada' })).not.toContain('searchPosts')
  })

  it('builds an author feed URL from a channel', () => {
    expect(blueskyFeedUrl({ channel: '@ada', limit: 5 })).toBe(
      'https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed?actor=ada.bsky.social&limit=5&filter=posts_no_replies'
    )
  })

  it('defaults to the Discover feed generator', () => {
    const url = blueskyFeedUrl({})
    expect(url).toContain('app.bsky.feed.getFeed?feed=')
    expect(url).toContain(encodeURIComponent('app.bsky.feed.generator/whats-hot'))
    expect(url).toContain('limit=25')
  })

  it('clamps the limit to [1, 100]', () => {
    expect(blueskyFeedUrl({ limit: 999 })).toContain('limit=100')
    expect(blueskyFeedUrl({ limit: 0 })).toContain('limit=1')
  })
})

describe('bluesky.fetchFeed', () => {
  it('refuses a keyword search with an actionable message instead of a bare 403', async () => {
    await expect(bluesky.fetchFeed!({ query: 'bitcoin' }, null)).rejects.toThrow(/authenticated session/i)
  })
})
