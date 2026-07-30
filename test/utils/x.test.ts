// @vitest-environment node
//
// Pure-logic tests for the X (Twitter) connector: the v2 timeline/search →
// SocialPost feed mapper. No network — the proxy round-trip is covered in
// test/server/twitter.post.test.ts.

import { describe, it, expect } from 'vitest'
import { mapTweets } from '~/connections/providers/x'

/** The first two mapped rows. Destructuring an array yields `T | undefined` under
 *  noUncheckedIndexedAccess; every fixture below is fixed-size and always produces
 *  the rows these tests name, so assert once here instead of at each use. */
function twoOf<T>(rows: T[]): [T, T] {
  return [rows[0]!, rows[1]!]
}

const users = [
  { id: 'u1', name: 'Ada Lovelace', username: 'ada' },
  { id: 'u2', name: 'Grace Hopper', username: 'grace' }
]

const raw = {
  data: [
    {
      id: '100',
      text: 'hello',
      created_at: '2024-01-02T03:04:05.000Z',
      author_id: 'u1',
      public_metrics: { like_count: 5, reply_count: 1, retweet_count: 2, impression_count: 100 }
    },
    {
      id: '200',
      text: 'world',
      created_at: '2024-01-03T00:00:00.000Z',
      author_id: 'u2'
    }
  ],
  includes: { users }
}

describe('mapTweets', () => {
  it('maps tweets to SocialPosts, joining the author from includes.users', () => {
    const posts = mapTweets(raw)
    // X returns newest first; the mapper keeps that order untouched.
    expect(posts.map((p) => p.id)).toEqual(['100', '200'])
    expect(posts[0]).toMatchObject({
      id: '100',
      provider: 'twitter',
      author: 'Ada Lovelace',
      handle: 'ada',
      text: 'hello'
    })
  })

  it('parses created_at to unix seconds', () => {
    const [a, b] = twoOf(mapTweets(raw))
    expect(a.createdAt).toBe(1704164645)
    expect(b.createdAt).toBe(1704240000)
  })

  it('builds the canonical x.com/status URL from the author handle', () => {
    expect(mapTweets(raw)[0]!.url).toBe('https://x.com/ada/status/100')
    // No matching author → the handle-less /i/status/ form.
    const orphan = mapTweets({ data: [{ id: '300', text: 'lonely', author_id: 'nope' }], includes: { users } })
    expect(orphan[0]).toMatchObject({ url: 'https://x.com/i/status/300', author: undefined, handle: undefined })
  })

  it('maps public_metrics to metrics and omits metrics when absent', () => {
    const [a, b] = twoOf(mapTweets(raw))
    expect(a.metrics).toEqual({ likes: 5, replies: 1, reposts: 2, views: 100 })
    // The second tweet has no public_metrics — the post omits `metrics` entirely.
    expect(b.metrics).toBeUndefined()
    expect('metrics' in b).toBe(false)
  })

  it('defaults createdAt to 0 when created_at is absent or unparseable', () => {
    const posts = mapTweets({ data: [{ id: '1' }, { id: '2', created_at: 'not-a-date' }] })
    expect(posts.map((p) => p.createdAt)).toEqual([0, 0])
  })

  it('honours the limit and clamps it', () => {
    expect(mapTweets(raw, { limit: 1 })).toHaveLength(1)
    expect(mapTweets(raw, { limit: 0 })).toHaveLength(1)
  })

  it('tolerates a null / empty / partial response', () => {
    expect(mapTweets(null)).toEqual([])
    expect(mapTweets(undefined)).toEqual([])
    expect(mapTweets({})).toEqual([])
    expect(mapTweets({ data: [] })).toEqual([])
  })
})
