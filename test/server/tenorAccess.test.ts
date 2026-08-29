// @vitest-environment node
//
// Key resolution + input validation + response trimming behind the Community
// Chat GIF/sticker proxy (server/api/community/chat/gifs.get.ts). Like
// mapTileAccess (see test/server/mapTileAccess.test.ts), the upstream host
// here is never attacker-chosen (Tenor's fixed API + a platform-held key), so
// there is no SSRF boundary to test — what matters is that q/limit/pos are
// validated before ever reaching the upstream URL, the key resolves the same
// runtimeConfig-then-env-fallback way every other platform-held secret in
// this codebase does, and a malformed Tenor result is dropped rather than
// crashing the whole search.

import { describe, it, expect, vi } from 'vitest'
import type { H3Event } from 'h3'

const cfgState = vi.hoisted(() => ({ runtimeConfig: {} as Record<string, unknown> }))

vi.mock('#app/nuxt', () => ({
  useRuntimeConfig: () => cfgState.runtimeConfig
}))

import {
  TenorError,
  parseTenorQuery,
  buildTenorSearchUrl,
  buildTenorFeaturedUrl,
  tenorProviderConfig,
  toTenorSearchResponse
} from '~/../server/utils/tenorAccess'

function fakeEvent(cloudflareEnv?: Record<string, string>): H3Event {
  return { context: cloudflareEnv ? { cloudflare: { env: cloudflareEnv } } : {} } as unknown as H3Event
}

describe('parseTenorQuery', () => {
  it('defaults an empty query to trending (empty q, default limit, no cursor)', () => {
    expect(parseTenorQuery({})).toEqual({ q: '', limit: 20, pos: undefined, kind: 'gif' })
  })

  it('trims q and clamps limit into [1, 50]', () => {
    expect(parseTenorQuery({ q: '  cats  ', limit: '5' })).toEqual({ q: 'cats', limit: 5, pos: undefined, kind: 'gif' })
    expect(parseTenorQuery({ limit: '999' }).limit).toBe(50)
    expect(parseTenorQuery({ limit: '0' }).limit).toBe(1)
  })

  it('rejects a query longer than the cap', () => {
    expect(() => parseTenorQuery({ q: 'x'.repeat(101) })).toThrow(TenorError)
  })

  it('rejects a non-integer limit', () => {
    expect(() => parseTenorQuery({ limit: 'lots' })).toThrow(TenorError)
  })

  it('passes an opaque pagination cursor through untouched', () => {
    expect(parseTenorQuery({ pos: 'abc123' }).pos).toBe('abc123')
  })

  it('rejects an oversized pos value', () => {
    expect(() => parseTenorQuery({ pos: 'x'.repeat(201) })).toThrow(TenorError)
  })

  it('rejects an unknown kind', () => {
    expect(() => parseTenorQuery({ kind: 'video' })).toThrow(TenorError)
  })
})

describe('buildTenorSearchUrl / buildTenorFeaturedUrl', () => {
  it('appends the key server-side plus the moderation/media-filter defaults', () => {
    const url = buildTenorSearchUrl({ q: 'cats', limit: 10 }, 'sekret')
    expect(url).toContain('https://tenor.googleapis.com/v2/search?')
    expect(url).toContain('key=sekret')
    expect(url).toContain('q=cats')
    expect(url).toContain('contentfilter=high')
    expect(url).toContain('media_filter=gif%2Ctinygif%2Cnanogif%2Cmediumgif%2Cwebp_transparent%2Ctinywebp_transparent%2Cgif_transparent')
    expect(url).not.toContain('searchfilter=')
  })

  it('asks Tenor for stickers when kind is sticker', () => {
    const url = buildTenorSearchUrl({ q: 'wave', limit: 10, kind: 'sticker' }, 'sekret')
    expect(url).toContain('searchfilter=sticker')
    expect(buildTenorFeaturedUrl({ q: '', limit: 20, kind: 'sticker' }, 'sekret')).toContain('searchfilter=sticker')
  })

  it('featured (trending) omits q entirely', () => {
    const url = buildTenorFeaturedUrl({ q: '', limit: 20 }, 'sekret')
    expect(url).toContain('https://tenor.googleapis.com/v2/featured?')
    expect(url).not.toContain('q=')
  })

  it('carries a pagination cursor when present', () => {
    const url = buildTenorSearchUrl({ q: 'cats', limit: 10, pos: 'cursor-1' }, 'sekret')
    expect(url).toContain('pos=cursor-1')
  })
})

describe('tenorProviderConfig', () => {
  it('prefers runtimeConfig over the env fallback', () => {
    cfgState.runtimeConfig = { tenorApiKey: 'from-config' }
    expect(tenorProviderConfig(fakeEvent({ TENOR_API_KEY: 'from-env' }))).toEqual({ apiKey: 'from-config' })
  })

  it('falls back to the Workers env binding when runtimeConfig is empty', () => {
    cfgState.runtimeConfig = { tenorApiKey: '' }
    expect(tenorProviderConfig(fakeEvent({ TENOR_API_KEY: 'from-env' })).apiKey).toBe('from-env')
  })

  it('resolves to an empty key when nothing is configured, rather than throwing', () => {
    cfgState.runtimeConfig = {}
    expect(tenorProviderConfig(fakeEvent()).apiKey).toBe('')
  })
})

describe('toTenorSearchResponse', () => {
  it('trims a well-formed Tenor payload to the client shape', () => {
    const out = toTenorSearchResponse({
      next: 'cursor-2',
      results: [{
        id: 'g1',
        media_formats: {
          gif: { url: 'https://tenor.test/full.gif', dims: [200, 150] },
          tinygif: { url: 'https://tenor.test/preview.gif', dims: [100, 75] }
        }
      }]
    })
    expect(out).toEqual({
      next: 'cursor-2',
      results: [{ id: 'g1', fullUrl: 'https://tenor.test/full.gif', previewUrl: 'https://tenor.test/preview.gif', width: 100, height: 75 }]
    })
  })

  it('drops a result missing an id or a usable image format instead of throwing', () => {
    const out = toTenorSearchResponse({
      results: [
        { media_formats: { gif: { url: 'https://tenor.test/a.gif' } } }, // no id
        { id: 'no-media' }, // no media_formats
        { id: 'mp4-only', media_formats: { mp4: { url: 'https://tenor.test/b.mp4' } } }, // cannot paint in <img>
        { id: 'sticker', media_formats: { webp_transparent: { url: 'https://tenor.test/c.webp', dims: [80, 80] } } }
      ]
    })
    expect(out.results).toEqual([
      { id: 'sticker', fullUrl: 'https://tenor.test/c.webp', previewUrl: 'https://tenor.test/c.webp', width: 80, height: 80 }
    ])
  })

  it('normalizes an absent/empty next cursor to null', () => {
    expect(toTenorSearchResponse({ results: [] }).next).toBeNull()
    expect(toTenorSearchResponse({ next: '', results: [] }).next).toBeNull()
  })
})
