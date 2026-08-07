// @vitest-environment node
//
// Pure-logic tests for the Discord connector: the messages → SocialPost feed
// mapper. No network — the proxy round-trip is covered in
// test/server/discord.post.test.ts.

import { describe, it, expect } from 'vitest'
import { mapDiscordMessages } from '~/connections/providers/discord'

/** The first two mapped rows. Destructuring an array yields `T | undefined` under
 *  noUncheckedIndexedAccess; every fixture below is fixed-size and always produces
 *  the rows these tests name, so assert once here instead of at each use. */
function twoOf<T>(rows: T[]): [T, T] {
  return [rows[0]!, rows[1]!]
}

const messages = [
  {
    id: '2',
    content: 'newest',
    timestamp: '2024-03-10T08:00:00.000Z',
    channel_id: '99',
    author: { id: '7', username: 'ada', global_name: 'Ada Lovelace' },
    attachments: [{ url: 'https://cdn.discord/a.png' }, { url: 'https://cdn.discord/b.png' }],
    reactions: [{ count: 3 }, { count: 4 }]
  },
  {
    id: '1',
    content: 'oldest',
    timestamp: '2024-03-10T07:00:00.000Z',
    channel_id: '99',
    author: { id: '8', username: 'grace' }
  }
]

describe('mapDiscordMessages', () => {
  it('maps an array of messages to SocialPosts in the order returned (newest first)', () => {
    const posts = mapDiscordMessages(messages)
    expect(posts.map((p) => p.id)).toEqual(['2', '1'])
    expect(posts.map((p) => p.provider)).toEqual(['discord', 'discord'])
    expect(posts[0]).toMatchObject({ channel: '99', text: 'newest' })
  })

  it('prefers global_name as author and uses username as handle', () => {
    const [first, second] = twoOf(mapDiscordMessages(messages))
    expect(first).toMatchObject({ author: 'Ada Lovelace', handle: 'ada' })
    // no global_name → fall back to the username as the author
    expect(second).toMatchObject({ author: 'grace', handle: 'grace' })
  })

  it('parses the ISO timestamp to exact unix seconds', () => {
    const [first] = twoOf(mapDiscordMessages(messages))
    expect(first.createdAt).toBe(1710057600) // 2024-03-10T08:00:00.000Z
  })

  it('sums reactions into metrics.likes and omits metrics when there are none', () => {
    const [first, second] = twoOf(mapDiscordMessages(messages))
    expect(first.metrics).toEqual({ likes: 7 })
    expect(second.metrics).toBeUndefined()
  })

  it('pulls attachment urls into media and leaves url undefined', () => {
    const [first, second] = twoOf(mapDiscordMessages(messages))
    expect(first.media).toEqual(['https://cdn.discord/a.png', 'https://cdn.discord/b.png'])
    expect(first.url).toBeUndefined()
    // no attachments → media omitted entirely
    expect(second.media).toBeUndefined()
  })

  it('tolerates a non-array / null / nullish response', () => {
    expect(mapDiscordMessages(null)).toEqual([])
    expect(mapDiscordMessages(undefined)).toEqual([])
    expect(mapDiscordMessages({} as never)).toEqual([])
  })

  it('honours the limit and clamps it', () => {
    expect(mapDiscordMessages(messages, { limit: 1 })).toHaveLength(1)
    expect(mapDiscordMessages(messages, { limit: 0 })).toHaveLength(1)
  })
})
