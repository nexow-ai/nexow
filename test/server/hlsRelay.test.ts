// @vitest-environment node
//
// The HLS relay behind ctx.embed.media()'s server-assisted fallback (see
// app/components/widgets/MediaEmbed.vue's setupDirectVideo/relayVideoUrl and
// server/api/connections/video-relay.get.ts). Reuses openHttp's SSRF boundary, so
// this suite focuses on what's NEW here: manifest detection, the URI-rewriting
// cascade (plain lines + #EXT-X-KEY/#EXT-X-MAP URI attributes, resolved against
// the manifest's own URL), and the segment content-type gate.

import { describe, it, expect, afterEach, vi } from 'vitest'
import { OpenHttpError, __resetOpenHttpCache } from '~/../server/utils/openHttp'
import {
  fetchHlsResource,
  isAllowedSegmentType,
  isHlsManifestResponse,
  rewriteHlsManifest
} from '~/../server/utils/hlsRelay'

const realFetch = globalThis.fetch

function mockFetch(impl: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  const spy = vi.fn(async (input: unknown, init?: RequestInit) => impl(String(input), init))
  globalThis.fetch = spy as unknown as typeof fetch
  return spy
}

const relay = (absoluteUrl: string) => `/api/connections/video-relay?u=${encodeURIComponent(absoluteUrl)}`

/** Drain a ReadableStream into a single byte count, the way the route consumes it. */
async function drain(body: ReadableStream<Uint8Array>): Promise<number> {
  const reader = body.getReader()
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
  }
  return total
}

afterEach(() => {
  globalThis.fetch = realFetch
  __resetOpenHttpCache()
  vi.restoreAllMocks()
})

describe('isHlsManifestResponse', () => {
  it('recognizes the standard HLS content-types', () => {
    const url = new URL('https://stream.example.com/live/master')
    expect(isHlsManifestResponse('application/vnd.apple.mpegurl', url)).toBe(true)
    expect(isHlsManifestResponse('application/x-mpegURL; charset=utf-8', url)).toBe(true)
  })

  it('falls back to the .m3u8 extension when a host mis-serves the type', () => {
    expect(isHlsManifestResponse('text/plain', new URL('https://stream.example.com/live/master.m3u8'))).toBe(true)
    expect(isHlsManifestResponse('application/octet-stream', new URL('https://stream.example.com/seg-1.ts'))).toBe(false)
  })
})

describe('isAllowedSegmentType', () => {
  it('allows the common HLS segment/key container types', () => {
    for (const type of ['video/mp2t', 'video/mp4', 'audio/aac', 'application/octet-stream']) {
      expect(isAllowedSegmentType(type)).toBe(true)
    }
  })

  it('rejects an unrelated type', () => {
    expect(isAllowedSegmentType('text/html')).toBe(false)
  })
})

describe('rewriteHlsManifest', () => {
  it('rewrites plain URI lines to absolute, relayed URLs and leaves tags/comments alone', () => {
    const manifest = [
      '#EXTM3U',
      '#EXT-X-VERSION:3',
      '#EXT-X-STREAM-INF:BANDWIDTH=1280000',
      'variant-720p.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=640000',
      'https://cdn.example.com/live/variant-360p.m3u8'
    ].join('\n')
    const out = rewriteHlsManifest(manifest, new URL('https://stream.example.com/live/master.m3u8'), relay)
    const lines = out.split('\n')
    expect(lines[0]).toBe('#EXTM3U')
    expect(lines[1]).toBe('#EXT-X-VERSION:3')
    expect(lines[3]).toBe(relay('https://stream.example.com/live/variant-720p.m3u8'))
    expect(lines[5]).toBe(relay('https://cdn.example.com/live/variant-360p.m3u8'))
  })

  it('resolves a relative segment URI against the manifest URL, not the origin root', () => {
    const manifest = ['#EXTM3U', '#EXTINF:6.0,', 'segments/seg-001.ts'].join('\n')
    const out = rewriteHlsManifest(manifest, new URL('https://stream.example.com/live/nested/media.m3u8'), relay)
    expect(out.split('\n')[2]).toBe(relay('https://stream.example.com/live/nested/segments/seg-001.ts'))
  })

  it('rewrites the URI attribute on #EXT-X-KEY and #EXT-X-MAP without touching the rest of the tag', () => {
    const manifest = [
      '#EXTM3U',
      '#EXT-X-KEY:METHOD=AES-128,URI="key.bin",IV=0x00000000000000000000000000000001',
      '#EXT-X-MAP:URI="init.mp4"',
      'seg-001.ts'
    ].join('\n')
    const out = rewriteHlsManifest(manifest, new URL('https://stream.example.com/live/media.m3u8'), relay)
    const lines = out.split('\n')
    expect(lines[1]).toBe(`#EXT-X-KEY:METHOD=AES-128,URI="${relay('https://stream.example.com/live/key.bin')}",IV=0x00000000000000000000000000000001`)
    expect(lines[2]).toBe(`#EXT-X-MAP:URI="${relay('https://stream.example.com/live/init.mp4')}"`)
    expect(lines[3]).toBe(relay('https://stream.example.com/live/seg-001.ts'))
  })

  it('leaves blank lines and unrelated tags untouched', () => {
    const manifest = ['#EXTM3U', '', '#EXT-X-ENDLIST'].join('\n')
    expect(rewriteHlsManifest(manifest, new URL('https://stream.example.com/live/media.m3u8'), relay)).toBe(manifest)
  })
})

describe('fetchHlsResource', () => {
  it('fetches and rewrites a manifest, reporting kind: manifest with no caching hints', async () => {
    mockFetch(() => new Response('#EXTM3U\nseg-001.ts', {
      status: 200,
      headers: { 'content-type': 'application/vnd.apple.mpegurl' }
    }))
    const res = await fetchHlsResource('https://stream.example.com/live/media.m3u8', null, relay)
    expect(res.kind).toBe('manifest')
    expect(res.contentType).toBe('application/vnd.apple.mpegurl')
    expect(res.text).toBe(`#EXTM3U\n${relay('https://stream.example.com/live/seg-001.ts')}`)
  })

  it('streams a segment through, forwarding Range and reporting kind: segment', async () => {
    const spy = mockFetch((url, init) => {
      expect((init!.headers as Record<string, string>).range).toBe('bytes=0-99')
      return new Response(new Uint8Array(100), {
        status: 206,
        headers: { 'content-type': 'video/mp2t', 'content-range': 'bytes 0-99/2000' }
      })
    })
    const res = await fetchHlsResource('https://stream.example.com/live/seg-001.ts', 'bytes=0-99', relay)
    expect(spy).toHaveBeenCalledTimes(1)
    expect(res.kind).toBe('segment')
    expect(res.status).toBe(206)
    expect(res.contentRange).toBe('bytes 0-99/2000')
  })

  it('passes a real (tiny) octet-stream key file through untouched', async () => {
    mockFetch(() => new Response(new Uint8Array(16), { status: 200, headers: { 'content-type': 'application/octet-stream' } }))
    const res = await fetchHlsResource('https://stream.example.com/live/key.bin', null, relay)
    expect(res.kind).toBe('segment')
    expect(await drain(res.body!)).toBe(16)
  })

  it('caps octet-stream FAR tighter than a real video segment type — not usable as a general file relay', async () => {
    const oversized = 65 * 1024 // over the 64KB octet-stream cap, well under the 32MB segment cap
    mockFetch(() => new Response(new Uint8Array(oversized), { status: 200, headers: { 'content-type': 'application/octet-stream' } }))
    const res = await fetchHlsResource('https://stream.example.com/live/not-a-key.bin', null, relay)
    await expect(drain(res.body!)).rejects.toThrow(/too large/i)
  })

  it('allows the same size through for a real segment content-type', async () => {
    const sameSize = 65 * 1024
    mockFetch(() => new Response(new Uint8Array(sameSize), { status: 200, headers: { 'content-type': 'video/mp2t' } }))
    const res = await fetchHlsResource('https://stream.example.com/live/seg-002.ts', null, relay)
    expect(await drain(res.body!)).toBe(sameSize)
  })

  it('rejects a segment whose content-type is not an allowed HLS resource type', async () => {
    mockFetch(() => new Response('<html></html>', { status: 200, headers: { 'content-type': 'text/html' } }))
    await expect(fetchHlsResource('https://stream.example.com/live/oops', null, relay)).rejects.toThrow(OpenHttpError)
  })

  it('refuses a blocked host before any request is made — same SSRF rules as openHttp', async () => {
    const spy = mockFetch(() => new Response('#EXTM3U', { headers: { 'content-type': 'application/vnd.apple.mpegurl' } }))
    await expect(fetchHlsResource('https://169.254.169.254/x', null, relay)).rejects.toThrow(OpenHttpError)
    expect(spy).not.toHaveBeenCalled()
  })
})
