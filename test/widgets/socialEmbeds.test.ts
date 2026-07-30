// @vitest-environment node
//
// Social embeds for saved board links: the point of saving a reel is watching it
// later without leaving Nexow. Every player URL here is BUILT by us from an id
// we parsed — we never render the provider's own oEmbed HTML (a blockquote plus
// a <script>, i.e. third-party script execution on our origin) and we never
// re-host the media. These tests pin that the id parsing is strict, because a
// loose parse is what turns "build a URL" back into "trust their input".

import { describe, it, expect } from 'vitest'
import { resolveMediaEmbed, tryResolveMediaEmbed } from '~/widgets/embedMedia'

function iframeUrl(url: string): string | null {
  const media = tryResolveMediaEmbed(url)
  return media?.kind === 'iframe' ? media.url : null
}

describe('social media embeds', () => {
  it('builds a TikTok player from the numeric video id', () => {
    expect(iframeUrl('https://www.tiktok.com/@someone/video/7311111111111111111'))
      .toBe('https://www.tiktok.com/embed/v2/7311111111111111111')
    expect(iframeUrl('https://m.tiktok.com/v/7311111111111111111.html'))
      .toBe('https://www.tiktok.com/embed/v2/7311111111111111111')
  })

  it('cannot build a TikTok player from a short link — there is no id in it', () => {
    // This is why resolveLinkPreview stores canonicalUrl, and why the tile
    // passes it as a fallback.
    expect(iframeUrl('https://vm.tiktok.com/ZMabcdef/')).toBeNull()
    expect(
      tryResolveMediaEmbed('https://vm.tiktok.com/ZMabcdef/', {
        fallbackUrl: 'https://www.tiktok.com/@a/video/7311111111111111111'
      })?.kind
    ).toBe('iframe')
  })

  it('builds Instagram post and reel embeds', () => {
    expect(iframeUrl('https://www.instagram.com/p/CabcDEfghij/'))
      .toBe('https://www.instagram.com/p/CabcDEfghij/embed/')
    expect(iframeUrl('https://www.instagram.com/reel/CabcDEfghij/?igsh=x'))
      .toBe('https://www.instagram.com/reel/CabcDEfghij/embed/')
  })

  it('builds an X embed from a status id, on either domain', () => {
    expect(iframeUrl('https://x.com/someone/status/1811111111111111111'))
      .toBe('https://platform.twitter.com/embed/Tweet.html?id=1811111111111111111')
    expect(iframeUrl('https://twitter.com/someone/status/1811111111111111111'))
      .toBe('https://platform.twitter.com/embed/Tweet.html?id=1811111111111111111')
  })

  it('builds Spotify and SoundCloud players', () => {
    expect(iframeUrl('https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT'))
      .toBe('https://open.spotify.com/embed/track/4cOdK2wGLETKBW3PvgPWqT')
    expect(iframeUrl('https://soundcloud.com/artist/some-track'))
      .toBe('https://w.soundcloud.com/player/?url=https%3A%2F%2Fsoundcloud.com%2Fartist%2Fsome-track')
  })

  it('keeps YouTube working alongside the new providers', () => {
    expect(iframeUrl('https://youtu.be/dQw4w9WgXcQ')).toContain('youtube-nocookie.com/embed/dQw4w9WgXcQ')
    expect(iframeUrl('https://www.youtube.com/shorts/dQw4w9WgXcQ')).toContain('/embed/dQw4w9WgXcQ')
  })

  it('refuses lookalike hosts and malformed ids rather than guessing', () => {
    expect(iframeUrl('https://nottiktok.com/@a/video/7311111111111111111')).toBeNull()
    expect(iframeUrl('https://www.tiktok.com/@someone/video/abc')).toBeNull()
    expect(iframeUrl('https://www.instagram.com/someuser/')).toBeNull()
    expect(iframeUrl('https://x.com/someone')).toBeNull()
    expect(iframeUrl('https://open.spotify.com/track/!!')).toBeNull()
  })

  it('tryResolveMediaEmbed answers null instead of throwing — "not playable" is normal', () => {
    expect(tryResolveMediaEmbed('https://example.com/an-article')).toBeNull()
    expect(tryResolveMediaEmbed('not a url')).toBeNull()
    expect(tryResolveMediaEmbed(null)).toBeNull()
    expect(tryResolveMediaEmbed('')).toBeNull()
    // …while the strict entry point still throws for callers that demand media.
    expect(() => resolveMediaEmbed('https://example.com/an-article')).toThrow()
  })

  it('never hands back a provider-supplied url — the origin is always the provider player', () => {
    const hosts = [
      'https://www.tiktok.com/@a/video/7311111111111111111',
      'https://www.instagram.com/reel/CabcDEfghij/',
      'https://x.com/a/status/1811111111111111111',
      'https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT'
    ].map((url) => new URL(iframeUrl(url)!).origin)
    expect(hosts).toEqual([
      'https://www.tiktok.com',
      'https://www.instagram.com',
      'https://platform.twitter.com',
      'https://open.spotify.com'
    ])
  })
})
