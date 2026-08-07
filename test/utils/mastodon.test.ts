// @vitest-environment node
//
// Pure-logic tests for the Mastodon connector: the HTML stripper, the statuses
// → SocialPost feed mapper (including boosts), instance normalization, and the
// URL builder. No network — reads go through the shared open-HTTP proxy,
// covered in test/server/openHttp.test.ts.

import { describe, it, expect } from 'vitest'
import {
  mapMastodonStatuses,
  mastodonFeedUrl,
  normalizeInstance,
  stripMastodonHtml
} from '~/connections/providers/mastodon'

const status = {
  id: '111',
  created_at: '2024-03-10T08:00:00.000Z',
  content: '<p>hello <a href="https://x.example">world</a></p><p>&amp; more</p>',
  url: 'https://mastodon.social/@ada/111',
  account: { username: 'ada', acct: 'ada', display_name: 'Ada' },
  favourites_count: 3,
  replies_count: 1,
  reblogs_count: 2,
  media_attachments: [{ preview_url: 'https://files.mastodon.social/p.jpg', url: 'https://files.mastodon.social/f.jpg' }]
}

const boost = {
  id: '222',
  created_at: '2024-03-10T09:00:00.000Z',
  content: '',
  account: { username: 'booster', acct: 'booster' },
  reblog: {
    id: '333',
    created_at: '2024-03-10T07:00:00.000Z',
    content: '<p>original</p>',
    url: 'https://hachyderm.io/@grace/333',
    account: { username: 'grace', acct: 'grace@hachyderm.io', display_name: 'Grace' },
    favourites_count: 9
  }
}

describe('stripMastodonHtml', () => {
  it('turns paragraphs/line breaks into newlines, drops tags, decodes entities', () => {
    expect(stripMastodonHtml('<p>a<br>b</p><p>c &amp; d &lt;e&gt;</p>')).toBe('a\nb\n\nc & d <e>')
    expect(stripMastodonHtml(undefined)).toBe('')
    expect(stripMastodonHtml('')).toBe('')
  })
})

describe('mapMastodonStatuses', () => {
  it('maps statuses to SocialPosts in the order returned', () => {
    const posts = mapMastodonStatuses([status, boost])
    expect(posts.map((p) => p.id)).toEqual(['111', '222'])
    expect(posts[0]).toMatchObject({
      provider: 'mastodon',
      author: 'Ada',
      handle: 'ada',
      text: 'hello world\n\n& more',
      createdAt: 1710057600,
      url: 'https://mastodon.social/@ada/111'
    })
  })

  it('maps a boost to the boosted status content/author, keyed by the outer id', () => {
    const [, b] = mapMastodonStatuses([status, boost])
    expect(b).toMatchObject({
      id: '222',
      author: 'Grace',
      handle: 'grace@hachyderm.io',
      text: 'original',
      createdAt: 1710054000,
      url: 'https://hachyderm.io/@grace/333',
      metrics: { likes: 9 }
    })
  })

  it('maps engagement counts to metrics and media attachments to media', () => {
    const [a] = mapMastodonStatuses([status])
    expect(a!.metrics).toEqual({ likes: 3, replies: 1, reposts: 2 })
    expect(a!.media).toEqual(['https://files.mastodon.social/p.jpg'])
  })

  it('honours the limit and clamps it', () => {
    expect(mapMastodonStatuses([status, boost], { limit: 1 })).toHaveLength(1)
    expect(mapMastodonStatuses([status, boost], { limit: 0 })).toHaveLength(1)
  })

  it('tolerates a null / non-array / partial response', () => {
    expect(mapMastodonStatuses(null)).toEqual([])
    expect(mapMastodonStatuses(undefined)).toEqual([])
    expect(mapMastodonStatuses([{}] as never)).toEqual([])
  })
})

describe('normalizeInstance', () => {
  it('strips protocol and path, falling back to mastodon.social', () => {
    expect(normalizeInstance('https://hachyderm.io/')).toBe('hachyderm.io')
    expect(normalizeInstance('mastodon.social')).toBe('mastodon.social')
    expect(normalizeInstance(' ')).toBe('mastodon.social')
    expect(normalizeInstance(undefined)).toBe('mastodon.social')
  })
})

describe('mastodonFeedUrl', () => {
  it('builds a hashtag timeline URL when a query is set (leading # optional)', () => {
    expect(mastodonFeedUrl({ query: '#fintech', limit: 10 })).toBe(
      'https://mastodon.social/api/v1/timelines/tag/fintech?limit=10'
    )
    expect(mastodonFeedUrl({ query: 'fintech', instance: 'hachyderm.io', limit: 10 })).toBe(
      'https://hachyderm.io/api/v1/timelines/tag/fintech?limit=10'
    )
  })

  it('defaults to the trending statuses of the chosen instance', () => {
    // NOT /timelines/public: mastodon.social answers that with 422 "requires an
    // authenticated user", while /trends/statuses is public.
    expect(mastodonFeedUrl({})).toBe('https://mastodon.social/api/v1/trends/statuses?limit=20')
    expect(mastodonFeedUrl({ instance: 'https://hachyderm.io/' })).toBe(
      'https://hachyderm.io/api/v1/trends/statuses?limit=20'
    )
  })

  it('clamps the limit to the Mastodon page cap [1, 40]', () => {
    expect(mastodonFeedUrl({ limit: 999 })).toContain('limit=40')
    expect(mastodonFeedUrl({ limit: 0 })).toContain('limit=1')
  })
})
