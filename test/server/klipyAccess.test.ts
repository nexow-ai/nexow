// @vitest-environment node
//
// Key resolution + input validation + response trimming behind the Community
// Chat GIF/sticker/meme proxy (server/api/community/chat/gifs.get.ts). Like
// mapTileAccess, the upstream host here is never attacker-chosen (KLIPY's
// fixed API + a platform-held key), so there is no SSRF boundary to test.

import { describe, it, expect, vi } from 'vitest'
import type { H3Event } from 'h3'

const cfgState = vi.hoisted(() => ({ runtimeConfig: {} as Record<string, unknown> }))

vi.mock('#app/nuxt', () => ({
  useRuntimeConfig: () => cfgState.runtimeConfig
}))

import {
  KlipyError,
  parseKlipyQuery,
  buildKlipySearchUrl,
  buildKlipyFeaturedUrl,
  klipyProviderConfig,
  toKlipySearchResponse
} from '~/../server/utils/klipyAccess'

function fakeEvent(cloudflareEnv?: Record<string, string>): H3Event {
  return { context: cloudflareEnv ? { cloudflare: { env: cloudflareEnv } } : {} } as unknown as H3Event
}

describe('parseKlipyQuery', () => {
  it('defaults an empty query to trending (empty q, default limit, no cursor)', () => {
    expect(parseKlipyQuery({})).toEqual({ q: '', limit: 20, pos: undefined, kind: 'gif' })
  })

  it('trims q and clamps limit into [1, 50]', () => {
    expect(parseKlipyQuery({ q: '  cats  ', limit: '5' })).toEqual({ q: 'cats', limit: 5, pos: undefined, kind: 'gif' })
    expect(parseKlipyQuery({ limit: '999' }).limit).toBe(50)
    expect(parseKlipyQuery({ limit: '0' }).limit).toBe(1)
  })

  it('rejects a query longer than the cap', () => {
    expect(() => parseKlipyQuery({ q: 'x'.repeat(101) })).toThrow(KlipyError)
  })

  it('rejects a non-integer limit', () => {
    expect(() => parseKlipyQuery({ limit: 'lots' })).toThrow(KlipyError)
  })

  it('passes an opaque pagination cursor through untouched', () => {
    expect(parseKlipyQuery({ pos: 'abc123' }).pos).toBe('abc123')
  })

  it('rejects an oversized pos value', () => {
    expect(() => parseKlipyQuery({ pos: 'x'.repeat(201) })).toThrow(KlipyError)
  })

  it('rejects an unknown kind', () => {
    expect(() => parseKlipyQuery({ kind: 'video' })).toThrow(KlipyError)
  })
})

describe('buildKlipySearchUrl / buildKlipyFeaturedUrl', () => {
  it('hits KLIPY v2 with the key, moderation, and image-only media filter', () => {
    const url = buildKlipySearchUrl({ q: 'cats', limit: 10 }, 'sekret')
    expect(url).toContain('https://api.klipy.com/v2/search?')
    expect(url).toContain('key=sekret')
    expect(url).toContain('q=cats')
    expect(url).toContain('contentfilter=high')
    expect(url).toContain('media_filter=gif%2Ctinygif%2Cnanogif%2Cmediumgif%2Cwebp_transparent%2Ctinywebp_transparent%2Cgif_transparent')
    expect(url).not.toContain('searchfilter=')
  })

  it('asks KLIPY for stickers when kind is sticker', () => {
    const url = buildKlipySearchUrl({ q: 'wave', limit: 10, kind: 'sticker' }, 'sekret')
    expect(url).toContain('searchfilter=sticker')
    expect(buildKlipyFeaturedUrl({ q: '', limit: 20, kind: 'sticker' }, 'sekret')).toContain('searchfilter=sticker')
  })

  it('uses the native v1 memes API when kind is meme', () => {
    const search = buildKlipySearchUrl({ q: 'this is fine', limit: 10, kind: 'meme' }, 'sekret')
    expect(search).toContain('https://api.klipy.com/api/v1/sekret/memes/search?')
    expect(search).toContain('q=this+is+fine')
    const trending = buildKlipyFeaturedUrl({ q: '', limit: 20, kind: 'meme' }, 'sekret')
    expect(trending).toContain('https://api.klipy.com/api/v1/sekret/memes/trending?')
  })

  it('featured (trending) omits q entirely', () => {
    const url = buildKlipyFeaturedUrl({ q: '', limit: 20 }, 'sekret')
    expect(url).toContain('https://api.klipy.com/v2/featured?')
    expect(url).not.toContain('q=')
  })

  it('carries a pagination cursor when present', () => {
    const url = buildKlipySearchUrl({ q: 'cats', limit: 10, pos: 'cursor-1' }, 'sekret')
    expect(url).toContain('pos=cursor-1')
  })
})

describe('klipyProviderConfig', () => {
  it('prefers runtimeConfig over the env fallback', () => {
    cfgState.runtimeConfig = { klipyApiKey: 'from-config' }
    expect(klipyProviderConfig(fakeEvent({ KLIPY_API_KEY: 'from-env' }))).toEqual({ apiKey: 'from-config' })
  })

  it('falls back to the Workers env binding when runtimeConfig is empty', () => {
    cfgState.runtimeConfig = { klipyApiKey: '' }
    expect(klipyProviderConfig(fakeEvent({ KLIPY_API_KEY: 'from-env' })).apiKey).toBe('from-env')
  })

  it('resolves to an empty key when nothing is configured, rather than throwing', () => {
    cfgState.runtimeConfig = {}
    expect(klipyProviderConfig(fakeEvent()).apiKey).toBe('')
  })
})

describe('toKlipySearchResponse', () => {
  it('trims a well-formed v2 payload to the client shape', () => {
    const out = toKlipySearchResponse({
      next: 'cursor-2',
      results: [{
        id: 'g1',
        media_formats: {
          gif: { url: 'https://klipy.test/full.gif', dims: [200, 150] },
          tinygif: { url: 'https://klipy.test/preview.gif', dims: [100, 75] }
        }
      }]
    })
    expect(out).toEqual({
      next: 'cursor-2',
      results: [{ id: 'g1', fullUrl: 'https://klipy.test/full.gif', previewUrl: 'https://klipy.test/preview.gif', width: 100, height: 75 }]
    })
  })

  it('drops a result missing an id or a usable image format instead of throwing', () => {
    const out = toKlipySearchResponse({
      results: [
        { media_formats: { gif: { url: 'https://klipy.test/a.gif' } } },
        { id: 'no-media' },
        { id: 'mp4-only', media_formats: { mp4: { url: 'https://klipy.test/b.mp4' } } },
        { id: 'sticker', media_formats: { webp_transparent: { url: 'https://klipy.test/c.webp', dims: [80, 80] } } }
      ]
    })
    expect(out.results).toEqual([
      { id: 'sticker', fullUrl: 'https://klipy.test/c.webp', previewUrl: 'https://klipy.test/c.webp', width: 80, height: 80 }
    ])
  })

  it('reads a native v1 memes payload and pages with last_page', () => {
    const out = toKlipySearchResponse({
      data: {
        current_page: 1,
        last_page: 3,
        data: [{
          id: 42,
          file: {
            webp: { sm: { url: 'https://klipy.test/m.webp', width: 80, height: 60 } },
            gif: { md: { url: 'https://klipy.test/m.gif', width: 200, height: 150 } }
          }
        }]
      }
    })
    expect(out).toEqual({
      next: '2',
      results: [{ id: '42', fullUrl: 'https://klipy.test/m.gif', previewUrl: 'https://klipy.test/m.webp', width: 80, height: 60 }]
    })
  })

  it('normalizes an absent/empty next cursor to null', () => {
    expect(toKlipySearchResponse({ results: [] }).next).toBeNull()
    expect(toKlipySearchResponse({ next: '', results: [] }).next).toBeNull()
  })
})
