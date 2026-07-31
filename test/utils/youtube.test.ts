// @vitest-environment node
//
// Pure-logic tests for the YouTube connector: the search.list → SocialPost feed
// mapper. No network — the proxy round-trip is covered in
// test/server/youtube.post.test.ts.

import { describe, it, expect } from 'vitest'
import { mapYouTubeSearch } from '~/connections/providers/youtube'

/** The first two mapped rows. Destructuring an array yields `T | undefined` under
 *  noUncheckedIndexedAccess; this fixture is fixed-size and always produces them. */
function twoOf<T>(rows: T[]): [T, T] {
  return [rows[0]!, rows[1]!]
}

const raw = {
  items: [
    {
      id: { videoId: 'abc123' },
      snippet: {
        title: 'First video',
        description: 'the description',
        channelTitle: 'Nexow',
        channelId: 'UC_nexow',
        publishedAt: '2024-06-01T12:00:00.000Z',
        thumbnails: {
          default: { url: 'https://i.ytimg.com/def.jpg' },
          medium: { url: 'https://i.ytimg.com/med.jpg' },
          high: { url: 'https://i.ytimg.com/high.jpg' }
        }
      }
    },
    {
      // a channel/playlist hit with no videoId — skipped
      id: {},
      snippet: { title: 'orphan' }
    },
    {
      id: { videoId: 'xyz789' },
      snippet: {
        title: 'Second video',
        channelTitle: 'Acme',
        channelId: 'UC_acme',
        publishedAt: '2024-01-02T00:00:00.000Z'
      }
    }
  ]
}

describe('mapYouTubeSearch', () => {
  it('maps search items to SocialPosts, skipping items with no videoId', () => {
    const posts = twoOf(mapYouTubeSearch(raw))
    expect(posts.map((p) => p.id)).toEqual(['abc123', 'xyz789'])
    expect(posts[0]).toMatchObject({
      id: 'abc123',
      provider: 'youtube',
      author: 'Nexow',
      handle: 'UC_nexow',
      channel: 'Nexow',
      text: 'First video'
    })
  })

  it('parses publishedAt to exact unix seconds', () => {
    const [first, second] = twoOf(mapYouTubeSearch(raw))
    expect(first.createdAt).toBe(1717243200) // 2024-06-01T12:00:00Z
    expect(second.createdAt).toBe(1704153600) // 2024-01-02T00:00:00Z
  })

  it('builds the watch URL and picks the high thumbnail into media', () => {
    const [first] = twoOf(mapYouTubeSearch(raw))
    expect(first.url).toBe('https://www.youtube.com/watch?v=abc123')
    expect(first.media).toEqual(['https://i.ytimg.com/high.jpg'])
  })

  it('omits media when the item has no thumbnails', () => {
    const second = twoOf(mapYouTubeSearch(raw)).find((p) => p.id === 'xyz789')
    expect(second?.media).toBeUndefined()
  })

  it('tolerates a null / empty / shapeless response', () => {
    expect(mapYouTubeSearch(null)).toEqual([])
    expect(mapYouTubeSearch({})).toEqual([])
    expect(mapYouTubeSearch({ items: [] })).toEqual([])
  })

  it('honours the limit', () => {
    expect(mapYouTubeSearch(raw, { limit: 1 })).toHaveLength(1)
  })
})
