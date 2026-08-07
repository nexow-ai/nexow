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
