// @vitest-environment node
//
// Pure-logic tests for the Lemmy connector: the post-view → SocialPost feed
// mapper, instance/community normalization, and the URL builder. No network —
// reads go through the shared open-HTTP proxy, covered in
// test/server/openHttp.test.ts.

import { describe, it, expect } from 'vitest'
import {
  lemmyFeedUrl,
  mapLemmyPosts,
  normalizeCommunity,
  normalizeLemmyInstance
} from '~/connections/providers/lemmy'

const linkPost = {
  post: {
    id: 501,
    name: 'Rust 2.0 announced',
    url: 'https://example.com/rust',
    ap_id: 'https://lemmy.ml/post/501',
    published: '2026-07-28T23:08:14.623354Z',
    thumbnail_url: 'https://lemmy.world/pictrs/image/t.jpg'
  },
  creator: { name: 'ada', display_name: 'Ada L', actor_id: 'https://lemmy.ca/u/ada' },
  community: { name: 'technology', title: 'Technology' },
  counts: { comments: 12, score: 88, upvotes: 90, downvotes: 2 }
}

const textPost = {
  post: {
    id: 502,
    name: 'What are you working on?',
    body: 'Weekly thread.',
    ap_id: 'https://lemmy.world/post/502',
    published: '2026-07-28T22:00:00Z'
  },
  creator: { name: 'grace' },
  community: { name: 'programming' },
  counts: {}
}

describe('mapLemmyPosts', () => {
  it('maps post views to SocialPosts in the order returned', () => {
    const posts = mapLemmyPosts({ posts: [linkPost, textPost] })
    expect(posts.map((p) => p.id)).toEqual(['501', '502'])
    expect(posts[0]).toMatchObject({
      provider: 'lemmy',
      author: 'Ada L',
      channel: 'c/technology',
      createdAt: 1785280094 // 2026-07-28T23:08:14Z
    })
  })

  it('uses ap_id as the canonical permalink (the origin instance, not ours)', () => {
    const [a] = mapLemmyPosts({ posts: [linkPost] })
    expect(a!.url).toBe('https://lemmy.ml/post/501')
  })

  it('builds a federated handle from the creator actor_id, bare when local-only', () => {
    const [a, b] = mapLemmyPosts({ posts: [linkPost, textPost] })
    expect(a!.handle).toBe('ada@lemmy.ca')
    expect(b!.handle).toBe('grace')
  })

  it('joins title with the body for a text post and with the link for a link post', () => {
    const [a, b] = mapLemmyPosts({ posts: [linkPost, textPost] })
    expect(a!.text).toBe('Rust 2.0 announced\n\nhttps://example.com/rust')
    expect(b!.text).toBe('What are you working on?\n\nWeekly thread.')
  })

  it('prefers upvotes for metrics.likes and omits metrics when counts are empty', () => {
    const [a, b] = mapLemmyPosts({ posts: [linkPost, textPost] })
    expect(a!.metrics).toEqual({ likes: 90, replies: 12 })
    expect(b!.metrics).toBeUndefined()
    // score is the fallback when upvotes is absent
    const scoreOnly = mapLemmyPosts({ posts: [{ ...linkPost, counts: { score: 7 } }] })
    expect(scoreOnly[0]!.metrics).toEqual({ likes: 7 })
  })

  it('pulls the thumbnail into media when present', () => {
    const [a, b] = mapLemmyPosts({ posts: [linkPost, textPost] })
    expect(a!.media).toEqual(['https://lemmy.world/pictrs/image/t.jpg'])
    expect(b!.media).toBeUndefined()
  })

  it('honours the limit and clamps it', () => {
    expect(mapLemmyPosts({ posts: [linkPost, textPost] }, { limit: 1 })).toHaveLength(1)
    expect(mapLemmyPosts({ posts: [linkPost, textPost] }, { limit: 0 })).toHaveLength(1)
  })

  it('tolerates a null / empty / partial response', () => {
    expect(mapLemmyPosts(null)).toEqual([])
    expect(mapLemmyPosts(undefined)).toEqual([])
    expect(mapLemmyPosts({})).toEqual([])
    expect(mapLemmyPosts({ posts: [{}] })).toEqual([])
  })
})

describe('normalizeLemmyInstance', () => {
  it('strips protocol and path, falling back to lemmy.world', () => {
    expect(normalizeLemmyInstance('https://lemm.ee/')).toBe('lemm.ee')
    expect(normalizeLemmyInstance('sh.itjust.works')).toBe('sh.itjust.works')
    expect(normalizeLemmyInstance(' ')).toBe('lemmy.world')
    expect(normalizeLemmyInstance(undefined)).toBe('lemmy.world')
  })
})

describe('normalizeCommunity', () => {
  it('strips c/, /c/ and @ prefixes but keeps the federated name@instance form', () => {
    expect(normalizeCommunity('c/technology')).toBe('technology')
    expect(normalizeCommunity('/c/programming')).toBe('programming')
    expect(normalizeCommunity('technology@lemmy.world')).toBe('technology@lemmy.world')
    expect(normalizeCommunity(undefined)).toBe('')
  })
})

describe('lemmyFeedUrl', () => {
  it('builds a post search URL when a query is set', () => {
    expect(lemmyFeedUrl({ query: 'bitcoin', limit: 10 })).toBe(
      'https://lemmy.world/api/v3/search?q=bitcoin&limit=10&type_=Posts&sort=New'
    )
  })

  it('builds a community listing from a channel', () => {
    expect(lemmyFeedUrl({ channel: 'c/technology', limit: 5 })).toBe(
      'https://lemmy.world/api/v3/post/list?limit=5&sort=Hot&community_name=technology'
    )
  })

  it('defaults to the instance hot listing and honours a custom instance', () => {
    expect(lemmyFeedUrl({})).toBe('https://lemmy.world/api/v3/post/list?limit=25&sort=Hot')
    expect(lemmyFeedUrl({ instance: 'https://lemm.ee' })).toBe(
      'https://lemm.ee/api/v3/post/list?limit=25&sort=Hot'
    )
  })

  it('clamps the limit to [1, 50]', () => {
    expect(lemmyFeedUrl({ limit: 999 })).toContain('limit=50')
    expect(lemmyFeedUrl({ limit: 0 })).toContain('limit=1')
  })
})
