// Saved-link board items, read side: the stored preview snapshot is JSON that
// was written from a scraped third-party page, so parsing it is a trust
// boundary — anything that would become an <img src> or an href is re-checked
// here rather than assumed safe because it is in our own table.

import { describe, it, expect } from 'vitest'
import {
  firstUrlIn,
  linkDisplayTitle,
  linkProviderIcon,
  linkProviderLabel,
  parseBoardLinkMeta
} from '~/utils/community/boardLink'

describe('parseBoardLinkMeta', () => {
  it('keeps the fields it recognises and defaults the provider', () => {
    expect(parseBoardLinkMeta({
      provider: 'youtube',
      title: '  A video  ',
      authorName: 'Someone',
      thumbnailUrl: 'https://i.ytimg.com/vi/x/hq.jpg'
    })).toEqual({
      provider: 'youtube',
      title: 'A video',
      authorName: 'Someone',
      thumbnailUrl: 'https://i.ytimg.com/vi/x/hq.jpg'
    })
    expect(parseBoardLinkMeta({ title: 'No provider' })).toEqual({ provider: 'web', title: 'No provider' })
  })

  it('drops thumbnails and canonical urls that are not https', () => {
    expect(parseBoardLinkMeta({ provider: 'web', thumbnailUrl: 'javascript:alert(1)' })!.thumbnailUrl).toBeUndefined()
    expect(parseBoardLinkMeta({ provider: 'web', thumbnailUrl: 'http://cdn.test/a.jpg' })!.thumbnailUrl).toBeUndefined()
    expect(parseBoardLinkMeta({ provider: 'web', canonicalUrl: 'javascript:alert(1)' })!.canonicalUrl).toBeUndefined()
  })

  it('returns null for anything that is not an object', () => {
    expect(parseBoardLinkMeta(null)).toBeNull()
    expect(parseBoardLinkMeta('nope')).toBeNull()
    expect(parseBoardLinkMeta([1, 2])).toBeNull()
  })
})

describe('link tile display', () => {
  it('names the source: known brand, then site name, then hostname', () => {
    expect(linkProviderLabel('tiktok', 'https://www.tiktok.com/x')).toBe('TikTok')
    expect(linkProviderLabel('web', 'https://www.example.com/x', 'Example Times')).toBe('Example Times')
    expect(linkProviderLabel('web', 'https://www.example.com/x')).toBe('example.com')
  })

  it('falls back to a readable slice of the url when nothing unfurled', () => {
    expect(linkDisplayTitle('https://www.instagram.com/reel/abc/', null)).toBe('instagram.com/reel/abc')
    expect(linkDisplayTitle('https://example.com/', null)).toBe('example.com')
    expect(linkDisplayTitle('https://example.com/x', { provider: 'web', title: 'Real title' })).toBe('Real title')
  })

  it('has an icon for every provider, known or not', () => {
    expect(linkProviderIcon('youtube')).toBe('i-lucide-youtube')
    expect(linkProviderIcon('something-new')).toBe('i-lucide-link')
    expect(linkProviderIcon(undefined)).toBe('i-lucide-link')
  })
})

describe('firstUrlIn', () => {
  it('mines the link out of shared text (Android share sheets send prose)', () => {
    expect(firstUrlIn('Check this out https://vm.tiktok.com/ZMabc/ so good'))
      .toBe('https://vm.tiktok.com/ZMabc/')
    expect(firstUrlIn('https://example.com/a.')).toBe('https://example.com/a')
    expect(firstUrlIn('no link here')).toBeNull()
    expect(firstUrlIn('')).toBeNull()
    expect(firstUrlIn(null)).toBeNull()
  })
})
