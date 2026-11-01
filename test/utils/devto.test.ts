// @vitest-environment node
//
// Pure-logic tests for the DEV Community connector: the article → SocialPost
// feed mapper, tag normalization, and the URL builder. No network — reads go
// through the shared open-HTTP proxy, covered in test/server/openHttp.test.ts.

import { describe, it, expect } from 'vitest'
import { devtoFeedUrl, mapDevtoArticles, normalizeDevtoTag } from '~/connections/providers/devto'

const article = {
  id: 4247992,
  title: 'Passkeys Explained Simply',
  description: 'You have probably seen that little prompt…',
  url: 'https://dev.to/thomasbnt/passkeys-explained-simply-52jk',
  published_at: '2026-07-27T21:09:04Z',
  comments_count: 18,
  public_reactions_count: 56,
  positive_reactions_count: 56,
  cover_image: 'https://media2.dev.to/cover.webp',
  tag_list: ['security', 'api', 'webdev'],
  user: { name: 'Thomas Bnt', username: 'thomasbnt' }
}

const minimal = {
  id: 2,
  title: 'Bare post',
  published_timestamp: '2026-07-26T10:00:00Z',
  tag_list: '',
  user: { username: 'anon' }
}

describe('mapDevtoArticles', () => {
  it('maps articles to SocialPosts in the order returned', () => {
    const posts = mapDevtoArticles([article, minimal])
    expect(posts.map((p) => p.id)).toEqual(['4247992', '2'])
    expect(posts[0]).toMatchObject({
      provider: 'devto',
      author: 'Thomas Bnt',
      handle: 'thomasbnt',
      channel: '#security',
      createdAt: 1785186544,
      url: 'https://dev.to/thomasbnt/passkeys-explained-simply-52jk'
    })
  })

  it('builds the text from title, description and hashtags', () => {
    const [a, b] = mapDevtoArticles([article, minimal])
    expect(a!.text).toBe(
      'Passkeys Explained Simply\n\nYou have probably seen that little prompt…\n\n#security #api #webdev'
    )
    // No description and no tags → just the title.
    expect(b!.text).toBe('Bare post')
    expect(b!.channel).toBeUndefined()
  })

  it('accepts tag_list as an array or a comma-joined string', () => {
    const [asString] = mapDevtoArticles([{ ...minimal, tag_list: 'rust, wasm' }])
    expect(asString!.text).toBe('Bare post\n\n#rust #wasm')
    expect(asString!.channel).toBe('#rust')
  })

  it('falls back to published_timestamp when published_at is absent', () => {
    const [, b] = mapDevtoArticles([article, minimal])
    expect(b!.createdAt).toBe(1785060000) // 2026-07-26T10:00:00Z
  })

  it('maps reactions/comments to metrics and omits metrics when absent', () => {
    const [a, b] = mapDevtoArticles([article, minimal])
    expect(a!.metrics).toEqual({ likes: 56, replies: 18 })
    expect(b!.metrics).toBeUndefined()
  })

  it('pulls the cover image into media when present', () => {
    const [a, b] = mapDevtoArticles([article, minimal])
    expect(a!.media).toEqual(['https://media2.dev.to/cover.webp'])
    expect(b!.media).toBeUndefined()
  })

  it('honours the limit and clamps it', () => {
    expect(mapDevtoArticles([article, minimal], { limit: 1 })).toHaveLength(1)
    expect(mapDevtoArticles([article, minimal], { limit: 0 })).toHaveLength(1)
  })

  it('tolerates a null / non-array / partial response', () => {
    expect(mapDevtoArticles(null)).toEqual([])
    expect(mapDevtoArticles(undefined)).toEqual([])
    expect(mapDevtoArticles([{}] as never)).toEqual([])
  })

  it('keeps an external canonical url when the API syndicates off-site', () => {
    const [post] = mapDevtoArticles([
      {
        id: 4935495,
        title: 'Cross-post',
        url: 'https://blog.example.com/post-slug',
        published_at: '2026-10-01T12:00:00Z',
        user: { username: 'mlh' }
      }
    ])
    expect(post!.url).toBe('https://blog.example.com/post-slug')
  })
})

describe('normalizeDevtoTag', () => {
  it('strips # and whitespace and lowercases (DEV tags are lowercase)', () => {
    expect(normalizeDevtoTag(' #Rust ')).toBe('rust')
    expect(normalizeDevtoTag('WebDev')).toBe('webdev')
    expect(normalizeDevtoTag(undefined)).toBe('')
  })
})

describe('devtoFeedUrl', () => {
  it('builds a tag listing when a query is set (query IS a tag here)', () => {
    expect(devtoFeedUrl({ query: '#Rust', limit: 10 })).toBe('https://dev.to/api/articles?per_page=10&tag=rust')
  })

  it('builds an author listing from a channel', () => {
    expect(devtoFeedUrl({ channel: '@ben', limit: 5 })).toBe(
      'https://dev.to/api/articles?per_page=5&username=ben'
    )
  })

  it('defaults to the latest articles', () => {
    expect(devtoFeedUrl({})).toBe('https://dev.to/api/articles?per_page=25')
  })

  it('clamps the limit to [1, 100]', () => {
    expect(devtoFeedUrl({ limit: 999 })).toContain('per_page=100')
    expect(devtoFeedUrl({ limit: 0 })).toContain('per_page=1')
  })
})
