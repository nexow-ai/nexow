// @vitest-environment node
//
// Pure-logic tests for the Spotify connector: the search / new-releases →
// SocialPost mapper and the release-date parser. No network — the proxy
// round-trip (OAuth2 token exchange included) is covered in
// test/server/spotify.post.test.ts.

import { describe, it, expect } from 'vitest'
import { mapSpotify, spotifyReleaseToEpoch } from '~/connections/providers/spotify'

const searchResponse = {
  tracks: {
    items: [
      {
        id: 't1',
        name: 'Song One',
        artists: [{ name: 'Artist A' }, { name: 'Artist B' }],
        external_urls: { spotify: 'https://open.spotify.com/track/t1' },
        album: { name: 'Album X', images: [{ url: 'https://img/large.jpg' }], release_date: '2024-03-15' }
      },
      { id: 't2', name: 'Song Two', artists: [{ name: 'Artist C' }], album: { name: 'Album Y', release_date: '2020' } }
    ]
  }
}

const newReleases = {
  albums: {
    items: [
      {
        id: 'a1',
        name: 'New Album',
        artists: [{ name: 'Band' }],
        external_urls: { spotify: 'https://open.spotify.com/album/a1' },
        images: [{ url: 'https://img/cover.jpg' }],
        release_date: '2024-03'
      }
    ]
  }
}

describe('spotifyReleaseToEpoch', () => {
  it('parses year, month, and day precision to UTC midnight seconds', () => {
    expect(spotifyReleaseToEpoch('2024')).toBe(1704067200) // 2024-01-01T00:00:00Z
    expect(spotifyReleaseToEpoch('2024-03')).toBe(1709251200) // 2024-03-01T00:00:00Z
    expect(spotifyReleaseToEpoch('2024-03-15')).toBe(1710460800) // 2024-03-15T00:00:00Z
  })

  it('returns 0 for absent or unparseable input', () => {
    expect(spotifyReleaseToEpoch(undefined)).toBe(0)
    expect(spotifyReleaseToEpoch('')).toBe(0)
    expect(spotifyReleaseToEpoch('not-a-date')).toBe(0)
  })
})

describe('mapSpotify', () => {
  it('maps a track search response to SocialPosts', () => {
    const posts = mapSpotify(searchResponse)
    expect(posts).toHaveLength(2)
    expect(posts[0]).toEqual({
      id: 't1',
      provider: 'spotify',
      author: 'Artist A, Artist B',
      channel: 'Album X',
      text: 'Song One',
      createdAt: 1710460800,
      url: 'https://open.spotify.com/track/t1',
      media: ['https://img/large.jpg']
    })
  })

  it('omits media and url when absent', () => {
    const [, second] = mapSpotify(searchResponse)
    expect(second?.media).toBeUndefined()
    expect(second?.url).toBeUndefined()
    expect(second?.createdAt).toBe(spotifyReleaseToEpoch('2020'))
  })

  it('maps a new-releases (albums) response, reading album images/release date', () => {
    const posts = mapSpotify(newReleases)
    expect(posts[0]).toMatchObject({
      id: 'a1',
      author: 'Band',
      text: 'New Album',
      createdAt: 1709251200,
      url: 'https://open.spotify.com/album/a1',
      media: ['https://img/cover.jpg']
    })
  })

  it('honours the limit and clamps it', () => {
    expect(mapSpotify(searchResponse, { limit: 1 })).toHaveLength(1)
    expect(mapSpotify(searchResponse, { limit: 0 })).toHaveLength(1)
  })

  it('tolerates an empty / nullish response', () => {
    expect(mapSpotify(null)).toEqual([])
    expect(mapSpotify({})).toEqual([])
    expect(mapSpotify({ tracks: { items: [] } })).toEqual([])
  })
})
