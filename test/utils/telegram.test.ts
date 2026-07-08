// @vitest-environment node
//
// Pure-logic tests for the Telegram connector: the getUpdates → SocialPost feed
// mapper. No network — the proxy round-trip is covered in
// test/server/telegram.post.test.ts.

import { describe, it, expect } from 'vitest'
import { mapTelegramUpdates } from '~/connections/providers/telegram'

const chatA = { id: -100123, title: 'Nexow News', username: 'nexownews', type: 'channel' }
const chatB = { id: 42, title: 'Private Chat', type: 'group' }

const updates = {
  ok: true,
  result: [
    {
      update_id: 1,
      channel_post: {
        message_id: 10,
        date: 1000,
        text: 'first',
        sender_chat: chatA,
        chat: chatA
      }
    },
    {
      update_id: 2,
      message: {
        message_id: 11,
        date: 3000,
        caption: 'with caption',
        from: { id: 7, first_name: 'Ada', last_name: 'Lovelace', username: 'ada' },
        chat: chatB
      }
    },
    {
      update_id: 3,
      channel_post: {
        message_id: 12,
        date: 2000,
        text: 'second',
        sender_chat: chatA,
        chat: chatA
      }
    }
  ]
}

describe('mapTelegramUpdates', () => {
  it('maps messages/channel posts to SocialPosts, newest first', () => {
    const posts = mapTelegramUpdates(updates)
    // newest (date 3000) first, then 2000, then 1000
    expect(posts.map((p) => p.id)).toEqual(['42_11', '-100123_12', '-100123_10'])
    expect(posts.map((p) => p.createdAt)).toEqual([3000, 2000, 1000])
  })

  it('normalizes author/handle/channel/url for a public channel post', () => {
    const [, , first] = mapTelegramUpdates(updates)
    expect(first).toMatchObject({
      id: '-100123_10',
      provider: 'telegram',
      channel: '@nexownews',
      text: 'first',
      url: 'https://t.me/nexownews/10'
    })
  })

  it('uses first+last name as author and caption as text for a user message', () => {
    const userPost = mapTelegramUpdates(updates).find((p) => p.id === '42_11')
    expect(userPost).toMatchObject({ author: 'Ada Lovelace', handle: 'ada', text: 'with caption' })
    // a private group with no username resolves no canonical URL
    expect(userPost?.url).toBeUndefined()
  })

  it('filters to a requested channel by @username, title, or numeric id', () => {
    expect(mapTelegramUpdates(updates, { channel: '@nexownews' }).every((p) => p.channel === '@nexownews')).toBe(true)
    expect(mapTelegramUpdates(updates, { channel: 'nexownews' })).toHaveLength(2)
    expect(mapTelegramUpdates(updates, { channel: 'Private Chat' }).map((p) => p.id)).toEqual(['42_11'])
    expect(mapTelegramUpdates(updates, { channel: '42' }).map((p) => p.id)).toEqual(['42_11'])
  })

  it('honours the limit and clamps it', () => {
    expect(mapTelegramUpdates(updates, { limit: 1 })).toHaveLength(1)
    expect(mapTelegramUpdates(updates, { limit: 0 })).toHaveLength(1)
  })

  it('tolerates an empty / failed / nullish response', () => {
    expect(mapTelegramUpdates(null)).toEqual([])
    expect(mapTelegramUpdates({ ok: false })).toEqual([])
    expect(mapTelegramUpdates({ ok: true, result: [] })).toEqual([])
  })
})
