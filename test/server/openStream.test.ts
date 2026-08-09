// @vitest-environment node
//
// The streaming video proxy behind ctx.video(). Reuses openHttp's SSRF boundary
// (parseOpenHttpUrl), so this suite focuses on what's NEW here: Range forwarding,
// the video-only content-type gate, and the streamed byte cap.

import { describe, it, expect, afterEach, vi } from 'vitest'
import { OpenHttpError, __resetOpenHttpCache } from '~/../server/utils/openHttp'
import { openStreamFetch } from '~/../server/utils/openStream'

const realFetch = globalThis.fetch

function mockFetch(impl: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  const spy = vi.fn(async (input: unknown, init?: RequestInit) => impl(String(input), init))
  globalThis.fetch = spy as unknown as typeof fetch
  return spy
}

function videoBody(bytes: number, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(new Uint8Array(bytes), {
    status,
    headers: { 'content-type': 'video/mp4', ...headers }
  })
}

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

describe('openStreamFetch', () => {
  it('streams a plain (unranged) request back as 200', async () => {
    mockFetch(() => videoBody(1024))
    const res = await openStreamFetch('https://cdn.example.com/clip.mp4', null)
    expect(res.status).toBe(200)
    expect(res.contentType).toBe('video/mp4')
    expect(await drain(res.body)).toBe(1024)
  })

  it('forwards the Range header upstream and returns a 206 with Content-Range', async () => {
    const spy = mockFetch((url, init) => {
      expect((init!.headers as Record<string, string>).range).toBe('bytes=0-99')
      return videoBody(100, 206, { 'content-range': 'bytes 0-99/1024', 'accept-ranges': 'bytes' })
    })
    const res = await openStreamFetch('https://cdn.example.com/clip.mp4', 'bytes=0-99')
    expect(spy).toHaveBeenCalledTimes(1)
    expect(res.status).toBe(206)
    expect(res.contentRange).toBe('bytes 0-99/1024')
    expect(res.acceptRanges).toBe('bytes')
  })

  it('rejects a response whose content-type is not an allowed video type', async () => {
    mockFetch(() => new Response('<html></html>', { status: 200, headers: { 'content-type': 'text/html' } }))
    await expect(openStreamFetch('https://cdn.example.com/not-a-video', null)).rejects.toThrow(OpenHttpError)
  })

  it('refuses a blocked host before any request is made — same SSRF rules as openHttp', async () => {
    const spy = mockFetch(() => videoBody(10))
    await expect(openStreamFetch('https://169.254.169.254/x', null)).rejects.toThrow(OpenHttpError)
    expect(spy).not.toHaveBeenCalled()
  })

  it('re-validates a redirect against the same rules before following it', async () => {
    mockFetch(() => new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest/meta-data' } }))
    await expect(openStreamFetch('https://cdn.example.com/redir.mp4', null)).rejects.toThrow(OpenHttpError)
  })

  it('follows a redirect to another public https URL, forwarding the same Range', async () => {
    const spy = mockFetch((url, init) => {
      if (url.includes('/redir')) {
        return new Response(null, { status: 302, headers: { location: 'https://cdn.example.com/final.mp4' } })
      }
      expect((init!.headers as Record<string, string>).range).toBe('bytes=10-20')
      return videoBody(11, 206, { 'content-range': 'bytes 10-20/1024' })
    })
    const res = await openStreamFetch('https://cdn.example.com/redir.mp4', 'bytes=10-20')
    expect(spy).toHaveBeenCalledTimes(2)
    expect(res.status).toBe(206)
  })

  it('errors the stream once more than the byte cap has passed through, without buffering the whole body upfront', async () => {
    const TOO_BIG = 64 * 1024 * 1024 + 1
    mockFetch(() => videoBody(TOO_BIG))
    const res = await openStreamFetch('https://cdn.example.com/huge.mp4', null)
    // Headers resolve fine (no upfront buffering) — the cap only bites once the
    // stream is actually consumed, matching how a chunked response is discovered
    // to be oversized only as bytes arrive.
    expect(res.status).toBe(200)
    await expect(drain(res.body)).rejects.toThrow(/too large/i)
  })

  it('surfaces a non-2xx, non-206 upstream status as a refusal', async () => {
    mockFetch(() => new Response('nope', { status: 404, headers: { 'content-type': 'video/mp4' } }))
    await expect(openStreamFetch('https://cdn.example.com/missing.mp4', null)).rejects.toThrow(OpenHttpError)
  })
})

// Audio, added 2026-08-09. The proxy accepted three VIDEO types and 415'd every audio
// one, so a podcast player, a birdsong clip on a map pin or a sound on an alert was
// unbuildable — and the sandbox's own CSP hint pointed authors at ctx.video(), the one
// path that rejected them. ctx.audio() rides this same route.
describe('openStreamFetch — audio', () => {
  afterEach(() => { globalThis.fetch = realFetch; __resetOpenHttpCache() })

  function mediaBody(contentType: string, bytes = 32): Response {
    return new Response(new Uint8Array(bytes), { status: 200, headers: { 'content-type': contentType } })
  }

  it('accepts the audio types browsers actually play', async () => {
    for (const type of ['audio/mpeg', 'audio/mp4', 'audio/aac', 'audio/ogg', 'audio/opus', 'audio/webm', 'audio/flac']) {
      mockFetch(() => mediaBody(type))
      const res = await openStreamFetch('https://cdn.example.com/clip', null)
      expect(res.contentType).toBe(type)
    }
  })

  it('accepts every spelling of wav, since one .wav file is served under all of them', async () => {
    for (const type of ['audio/wav', 'audio/x-wav', 'audio/wave', 'audio/vnd.wave']) {
      mockFetch(() => mediaBody(type))
      const res = await openStreamFetch('https://cdn.example.com/clip.wav', null)
      expect(res.contentType).toBe(type)
    }
  })

  it('still refuses anything that is not audio or video', async () => {
    // The rule this proxy exists to enforce is unchanged by adding audio: it must
    // never become a same-origin relay for arbitrary files.
    for (const type of ['text/html', 'application/javascript', 'image/png', 'application/octet-stream']) {
      mockFetch(() => mediaBody(type))
      await expect(openStreamFetch('https://cdn.example.com/x', null)).rejects.toThrow(/audio or video/i)
    }
  })

  it('asks for audio in the Accept header, so a strict host cannot 406 an mp3', async () => {
    let init: RequestInit | undefined
    mockFetch((_u, i) => { init = i; return mediaBody('audio/mpeg') })
    await openStreamFetch('https://cdn.example.com/ep.mp3', null)
    expect(String((init!.headers as Record<string, string>).accept)).toContain('audio/*')
  })

  it('forwards Range for audio too, so seeking a long episode works', async () => {
    let init: RequestInit | undefined
    mockFetch((_u, i) => {
      init = i
      return new Response(new Uint8Array(11), {
        status: 206,
        headers: { 'content-type': 'audio/mpeg', 'content-range': 'bytes 10-20/9999' }
      })
    })
    const res = await openStreamFetch('https://cdn.example.com/ep.mp3', 'bytes=10-20')
    expect((init!.headers as Record<string, string>).range).toBe('bytes=10-20')
    expect(res.status).toBe(206)
    expect(res.contentRange).toBe('bytes 10-20/9999')
  })
})

// Redirects, widened from exactly one to three on 2026-08-09. A media/image CDN
// routinely answers vanity host -> regional edge -> signed object URL, and refusing at
// the second hop surfaced as a bare 502 indistinguishable from a dead link.
describe('openStreamFetch — redirect chains', () => {
  afterEach(() => { globalThis.fetch = realFetch; __resetOpenHttpCache() })

  function redirectTo(location: string): Response {
    return new Response(null, { status: 302, headers: { location } })
  }

  it('follows a multi-hop CDN chain instead of failing at the second', async () => {
    const seen: string[] = []
    const spy = mockFetch((url) => {
      seen.push(url)
      if (url.includes('vanity')) return redirectTo('https://edge.example.com/a.mp4')
      if (url.includes('edge')) return redirectTo('https://signed.example.com/a.mp4?sig=1')
      return new Response(new Uint8Array(8), { status: 200, headers: { 'content-type': 'video/mp4' } })
    })
    const res = await openStreamFetch('https://vanity.example.com/a.mp4', null)
    expect(res.status).toBe(200)
    expect(spy).toHaveBeenCalledTimes(3)
    expect(seen[2]).toContain('signed.example.com')
  })

  it('refuses a redirect LOOP rather than following it forever', async () => {
    mockFetch(() => redirectTo('https://loop.example.com/next'))
    await expect(openStreamFetch('https://loop.example.com/a.mp4', null)).rejects.toThrow(/too many times/i)
  })

  it('re-validates EVERY hop, so a chain cannot walk into a blocked host', async () => {
    // The whole reason redirects are followed by hand: a 302 into link-local space
    // would otherwise sail past the SSRF rules the first URL was checked against.
    mockFetch((url) => (url.includes('cdn') ? redirectTo('http://169.254.169.254/latest/meta-data/') : new Response(null)))
    await expect(openStreamFetch('https://cdn.example.com/a.mp4', null)).rejects.toThrow(OpenHttpError)
  })
})
