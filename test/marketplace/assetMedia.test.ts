// A listing's gallery is the one part of the marketplace payload that gets
// rendered as markup — <img src>, <video src>, an <iframe>. So the interesting
// tests here are not "does it parse" but "what does it refuse": a `javascript:` URL
// reaching an attribute is the only input on a listing page that could stop being
// content and start being code.
//
// The server sanitizer enforces the same rules independently (migration 0087);
// these cover the client half, which is what a page actually renders from.

import { describe, it, expect } from 'vitest'
import {
  MAX_ASSET_MEDIA,
  isMediaUrl,
  mediaTypeOf,
  parseAssetMedia,
  videoEmbedUrl
} from '~/marketplace/assetTypes'

describe('what counts as a media URL', () => {
  it('accepts ordinary https links', () => {
    expect(isMediaUrl('https://cdn.example.com/shot.png')).toBe(true)
    expect(isMediaUrl('https://example.com/a/b/c?v=2')).toBe(true)
  })

  it('refuses every scheme that is not https', () => {
    expect(isMediaUrl('javascript:alert(1)')).toBe(false)
    expect(isMediaUrl('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=')).toBe(false)
    expect(isMediaUrl('http://example.com/shot.png')).toBe(false)
    expect(isMediaUrl('//example.com/shot.png')).toBe(false)
  })

  it('refuses anything with whitespace or quoting in it', () => {
    expect(isMediaUrl('https://example.com/a b.png')).toBe(false)
    expect(isMediaUrl('https://example.com/"onload="x')).toBe(false)
  })

  it('refuses the empty and the absurd', () => {
    expect(isMediaUrl('')).toBe(false)
    expect(isMediaUrl(`https://example.com/${'a'.repeat(1200)}`)).toBe(false)
  })
})

describe('guessing what a link is', () => {
  it('reads a video from its extension', () => {
    expect(mediaTypeOf('https://cdn.example.com/demo.mp4')).toBe('video')
    expect(mediaTypeOf('https://cdn.example.com/demo.WEBM')).toBe('video')
  })

  it('reads a video from the hosts that serve it without one', () => {
    expect(mediaTypeOf('https://youtu.be/dQw4w9WgXcQ')).toBe('video')
    expect(mediaTypeOf('https://vimeo.com/123456789')).toBe('video')
  })

  it('ignores query strings when looking at the extension', () => {
    expect(mediaTypeOf('https://cdn.example.com/demo.mp4?token=abc')).toBe('video')
  })

  it('treats everything else as an image', () => {
    expect(mediaTypeOf('https://cdn.example.com/shot.png')).toBe('image')
    expect(mediaTypeOf('https://cdn.example.com/screenshot')).toBe('image')
  })
})

describe('parsing a gallery off the wire', () => {
  it('keeps well-formed items', () => {
    const media = parseAssetMedia([
      { type: 'image', url: 'https://example.com/a.png', caption: 'The canvas' },
      { type: 'video', url: 'https://example.com/b.mp4' }
    ])
    expect(media).toEqual([
      { type: 'image', url: 'https://example.com/a.png', caption: 'The canvas' },
      { type: 'video', url: 'https://example.com/b.mp4' }
    ])
  })

  // One bad entry must not cost the author their whole gallery.
  it('drops unusable items and keeps the rest', () => {
    const media = parseAssetMedia([
      { type: 'image', url: 'javascript:alert(1)' },
      { type: 'image', url: 'https://example.com/ok.png' },
      'not an object',
      { type: 'image' }
    ])
    expect(media).toEqual([{ type: 'image', url: 'https://example.com/ok.png' }])
  })

  it('normalises an unknown type to an image', () => {
    expect(parseAssetMedia([{ type: 'gif', url: 'https://example.com/a.png' }])[0]?.type).toBe('image')
  })

  it('caps the gallery', () => {
    const many = Array.from({ length: 20 }, (_, i) => ({ type: 'image', url: `https://example.com/${i}.png` }))
    expect(parseAssetMedia(many)).toHaveLength(MAX_ASSET_MEDIA)
  })

  it('answers with an empty gallery for anything that is not a list', () => {
    expect(parseAssetMedia(null)).toEqual([])
    expect(parseAssetMedia({ url: 'https://example.com/a.png' })).toEqual([])
    expect(parseAssetMedia(undefined)).toEqual([])
  })
})

describe('embedding a demo clip', () => {
  it('turns the share links people actually have into players', () => {
    expect(videoEmbedUrl('https://youtu.be/dQw4w9WgXcQ')).toBe('https://www.youtube.com/embed/dQw4w9WgXcQ')
    expect(videoEmbedUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ')).toBe(
      'https://www.youtube.com/embed/dQw4w9WgXcQ'
    )
    expect(videoEmbedUrl('https://vimeo.com/123456789')).toBe('https://player.vimeo.com/video/123456789')
  })

  // A direct file needs no iframe — the <video> tag plays it, which is both
  // lighter and not a third-party frame.
  it('leaves a direct file alone', () => {
    expect(videoEmbedUrl('https://cdn.example.com/demo.mp4')).toBeNull()
  })
})
