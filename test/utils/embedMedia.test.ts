// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  resolveCameraEmbed,
  resolveMediaEmbed,
  resolveWebEmbed,
  sameEmbeddedMedia,
  youtubeWatchUrl
} from '~/widgets/embedMedia'

describe('resolveMediaEmbed', () => {
  it('converts YouTube watch URLs to nocookie embeds', () => {
    const media = resolveMediaEmbed('https://www.youtube.com/watch?v=M7lc1UVf-VE&t=1m30s')
    expect(media.kind).toBe('iframe')
    expect(media.provider).toBe('youtube')
    const url = new URL(media.url)
    expect(url.origin).toBe('https://www.youtube-nocookie.com')
    expect(url.pathname).toBe('/embed/M7lc1UVf-VE')
    expect(url.searchParams.get('start')).toBe('90')
  })

  it('supports short YouTube and Shorts URLs', () => {
    expect(resolveMediaEmbed('https://youtu.be/M7lc1UVf-VE').url).toContain('/embed/M7lc1UVf-VE')
    expect(resolveMediaEmbed('https://www.youtube.com/shorts/M7lc1UVf-VE').url).toContain('/embed/M7lc1UVf-VE')
  })

  it('keeps the channel on a YouTube live-stream URL instead of reading it as a video id', () => {
    const channel = 'UCLA_DiR1FfKNvjuUpBHmylQ'
    for (const source of [
      `https://www.youtube.com/embed/live_stream?channel=${channel}`,
      `https://www.youtube.com/channel/${channel}/live`
    ]) {
      const media = resolveMediaEmbed(source)
      const url = new URL(media.url)
      expect(url.origin).toBe('https://www.youtube-nocookie.com')
      expect(url.pathname).toBe('/embed/live_stream')
      expect(url.searchParams.get('channel')).toBe(channel)
      expect(media.title).toBe('YouTube live stream')
    }

    // Without a channel there is nothing to play, so it is not a media URL at all.
    expect(() => resolveMediaEmbed('https://www.youtube.com/embed/live_stream')).toThrow(
      'not an embeddable media source'
    )
  })

  it('points the YouTube fallback link at the page behind an embed', () => {
    expect(youtubeWatchUrl(resolveMediaEmbed('https://youtu.be/M7lc1UVf-VE').url))
      .toBe('https://www.youtube.com/watch?v=M7lc1UVf-VE')
    expect(youtubeWatchUrl(resolveMediaEmbed('https://www.youtube.com/channel/UCLA_DiR1FfKNvjuUpBHmylQ/live').url))
      .toBe('https://www.youtube.com/channel/UCLA_DiR1FfKNvjuUpBHmylQ/live')
    expect(youtubeWatchUrl('https://player.vimeo.com/video/123456789')).toBeNull()
  })

  it('converts SRG SSR Play URLs with URNs to their official embed URL', () => {
    const media = resolveMediaEmbed(
      'https://www.rts.ch/play/tv/19h30/video/19h30?urn=urn:rts:video:913125ca-f57e-34f2-833c-c3bdc44f154c'
    )
    expect(media.kind).toBe('iframe')
    expect(media.provider).toBe('srg-ssr')
    const url = new URL(media.url)
    expect(url.origin).toBe('https://www.rts.ch')
    expect(url.pathname).toBe('/play/embed')
    expect(url.searchParams.get('urn')).toBe('urn:rts:video:913125ca-f57e-34f2-833c-c3bdc44f154c')
  })

  it('converts SRG SSR live URLs with live IDs to their official embed URL', () => {
    const media = resolveMediaEmbed('https://www.rts.ch/play/tv/direct/rts-2?tvLiveId=3608517')
    expect(media.kind).toBe('iframe')
    expect(media.provider).toBe('srg-ssr')
    const url = new URL(media.url)
    expect(url.origin).toBe('https://www.rts.ch')
    expect(url.pathname).toBe('/play/embed')
    expect(url.searchParams.get('urn')).toBe('urn:rts:video:3608517')
  })

  it('supports Vimeo page URLs', () => {
    const media = resolveMediaEmbed('https://vimeo.com/123456789')
    expect(media.kind).toBe('iframe')
    expect(media.provider).toBe('vimeo')
    expect(media.url).toBe('https://player.vimeo.com/video/123456789')
  })

  it('supports direct HTTPS video files', () => {
    const media = resolveMediaEmbed('https://cdn.example.com/path/video.webm?token=ok', { title: 'Demo' })
    expect(media).toEqual({
      kind: 'video',
      provider: 'direct',
      url: 'https://cdn.example.com/path/video.webm?token=ok',
      title: 'Demo',
      contentType: 'video/webm'
    })
  })

  it('renders regular HTTPS pages through the web embed path only', () => {
    const media = resolveWebEmbed('https://tvgd.roundshot.com/bretaye/#/', { title: 'Villars livecam' })
    expect(media.kind).toBe('iframe')
    expect(media.provider).toBe('web')
    expect(media.url).toBe('https://tvgd.roundshot.com/bretaye/#/')
    expect(media.title).toBe('Villars livecam')
    expect(media.allow).toContain('fullscreen')
    expect(media.sandbox).toContain('allow-scripts')
    expect(media.sandbox).toContain('allow-same-origin')

    expect(() => resolveMediaEmbed('https://tvgd.roundshot.com/bretaye/#/')).toThrow(
      'not an embeddable media source'
    )
  })

  it('creates local camera embeds without an external URL', () => {
    expect(resolveCameraEmbed({ title: 'Selfie cam', facingMode: 'user' })).toEqual({
      kind: 'camera',
      provider: 'device',
      url: 'device:camera',
      title: 'Selfie cam',
      facingMode: 'user'
    })
    expect(sameEmbeddedMedia(
      resolveCameraEmbed({ facingMode: 'user' }),
      resolveCameraEmbed({ facingMode: 'environment' })
    )).toBe(false)
  })

  it('rejects unsupported or non-HTTPS URLs', () => {
    expect(() => resolveMediaEmbed('http://example.com/video.mp4')).toThrow('HTTPS')
    expect(() => resolveWebEmbed('http://example.com')).toThrow('HTTPS')
    expect(() => resolveMediaEmbed('https://example.com/page')).toThrow(
      'This URL is not an embeddable media source. Use an embeddable media link or a direct HTTPS video file.'
    )
  })

  it('compares embedded media by player-relevant fields', () => {
    const a = resolveMediaEmbed('https://youtu.be/M7lc1UVf-VE', { title: 'A' })
    const b = resolveMediaEmbed('https://www.youtube.com/watch?v=M7lc1UVf-VE', { title: 'A' })
    const c = resolveMediaEmbed('https://www.youtube.com/watch?v=M7lc1UVf-VE', { title: 'B' })

    expect(sameEmbeddedMedia(a, b)).toBe(true)
    expect(sameEmbeddedMedia(a, c)).toBe(false)
    expect(sameEmbeddedMedia(a, null)).toBe(false)
    expect(sameEmbeddedMedia(null, null)).toBe(true)
  })

  it('compares blocked web embed metadata', () => {
    const base = resolveWebEmbed('https://www.forexfactory.com/', { title: 'Forex Factory' })
    const blocked = {
      ...base,
      blocked: {
        reason: 'frame-ancestors' as const,
        message: 'Blocked',
        header: 'content-security-policy',
        headerValue: "frame-ancestors 'self'"
      }
    }

    expect(sameEmbeddedMedia(base, blocked)).toBe(false)
    expect(sameEmbeddedMedia(blocked, { ...blocked })).toBe(true)
  })

  it('does not rely on a hard-coded blocked host list for web embeds', () => {
    const media = resolveWebEmbed('https://www.forexfactory.com/', { title: 'Forex Factory Calendar' })

    expect(media.kind).toBe('iframe')
    expect(media.provider).toBe('web')
    expect(media.blocked).toBeUndefined()
  })

  // A web embed frame carries `allow-same-origin` next to `allow-scripts`, and it
  // renders in the HOST document. Cross-origin that is fine and necessary; on our
  // OWN origin the frame is not sandboxed from us at all — it reaches
  // window.parent, localStorage/IndexedDB and cookie-authenticated /api calls.
  // ctx.embed.web() is callable from widget code (marketplace, model-written, or
  // a collaborator's on a shared screen), so this is the line between the sandbox
  // and the account.
  describe('app-origin web embeds', () => {
    const APP_ORIGIN = 'https://app.nexow.test'

    afterEach(() => {
      vi.unstubAllGlobals()
    })

    function inBrowserAt(origin: string) {
      vi.stubGlobal('window', { location: { origin } })
    }

    it('refuses a web embed pointing back at the app itself', () => {
      inBrowserAt(APP_ORIGIN)
      for (const target of [APP_ORIGIN, `${APP_ORIGIN}/`, `${APP_ORIGIN}/r/abc?x=1#h`]) {
        expect(() => resolveWebEmbed(target)).toThrow('Nexow itself cannot be embedded')
      }
    })

    it('still allows third-party pages, including lookalike hosts', () => {
      inBrowserAt(APP_ORIGIN)
      // A different port or scheme is a different origin, and a host that merely
      // ends with ours is a different host — neither may be refused by accident.
      for (const target of ['https://example.com/page', 'https://evil-app.nexow.test/', 'https://app.nexow.test.evil.com/']) {
        expect(resolveWebEmbed(target).provider).toBe('web')
      }
    })

    it('is inert with no window (SSR), where no host document exists to escape into', () => {
      expect(resolveWebEmbed(`${APP_ORIGIN}/`).provider).toBe('web')
    })
  })
})
