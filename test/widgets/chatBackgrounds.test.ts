// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { BACKGROUND_CATEGORIES, commonsSearchUrl, parseBackgroundChoice, parseCommonsImages } from '~/widgets/chatBackgrounds'

describe('commonsSearchUrl', () => {
  it('builds a keyless, CORS-enabled Commons search for a category or free text', () => {
    const u = new URL(commonsSearchUrl('mountains', { limit: 5 }))
    expect(u.origin + u.pathname).toBe('https://commons.wikimedia.org/w/api.php')
    expect(u.searchParams.get('origin')).toBe('*')
    expect(u.searchParams.get('gsrsearch')).toBe('filetype:bitmap mountains landscape panorama')
    expect(u.searchParams.get('gsrlimit')).toBe('5')
    expect(u.searchParams.get('iiurlwidth')).toBe('1920')
    expect(new URL(commonsSearchUrl('red pandas')).searchParams.get('gsrsearch')).toBe('filetype:bitmap red pandas')
    expect(BACKGROUND_CATEGORIES.map((c) => c.id)).toContain('gaming')
  })
})

describe('parseCommonsImages', () => {
  const page = (id: number, over: Record<string, unknown> = {}, index = id) => ({
    pageid: id,
    index,
    title: `File:Pic ${id}.jpg`,
    imageinfo: [{ mime: 'image/jpeg', width: 4000, height: 2500, thumburl: `https://upload.wikimedia.org/x/1920px-pic${id}.jpg`, extmetadata: { Artist: { value: '<a href="x">Ann</a>' }, LicenseShortName: { value: 'CC BY-SA 4.0' } }, ...over }]
  })
  it('keeps landscape bitmaps in search order, strips html credits, derives a thumb', () => {
    const json = { query: { pages: { b: page(2), a: page(1), tiny: page(3, { width: 800 }), portrait: page(4, { width: 2000, height: 3000 }), svg: page(5, { mime: 'image/svg+xml' }) } } }
    const out = parseCommonsImages(json)
    expect(out.map((i) => i.id)).toEqual(['1', '2'])
    expect(out[0]).toMatchObject({ title: 'Pic 1', credit: 'Ann', license: 'CC BY-SA 4.0', thumb: 'https://upload.wikimedia.org/x/480px-pic1.jpg', width: 4000 })
    expect(out[0]).not.toHaveProperty('index')
  })
  it('tolerates garbage', () => {
    expect(parseCommonsImages(null)).toEqual([])
    expect(parseCommonsImages({ query: {} })).toEqual([])
  })
})

describe('parseBackgroundChoice', () => {
  it('accepts only an https image choice and defaults the dim', () => {
    expect(parseBackgroundChoice(null)).toEqual({ mode: 'none' })
    expect(parseBackgroundChoice({ mode: 'image', image: { url: 'http://x' } })).toEqual({ mode: 'none' })
    const ok = parseBackgroundChoice({ mode: 'image', image: { id: '1', url: 'https://x/1.jpg', title: 'T', width: 2000, height: 1000 }, dim: 2 })
    expect(ok).toMatchObject({ mode: 'image', dim: 0.72, image: { url: 'https://x/1.jpg', thumb: 'https://x/1.jpg', title: 'T' } })
  })
})
