// @vitest-environment node
//
// "Generate with Higgsfield…" server side (server/utils/higgsfield.ts +
// /api/connections/higgsfield): the two fixed models, the request lifecycle mapped
// onto one small status shape, and a download whose URL comes from Higgsfield's own
// status answer — never from the caller.

import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest'
import { createError } from 'h3'
import {
  HIGGSFIELD_ASPECT_RATIOS as CLIENT_RATIOS,
  HIGGSFIELD_VIDEO_DURATIONS as CLIENT_DURATIONS
} from '~/connections/higgsfieldGenerate'
import {
  HIGGSFIELD_ASPECT_RATIOS,
  HIGGSFIELD_VIDEO_DURATIONS,
  higgsfieldSubmitBody,
  normalizeHiggsfieldStatus
} from '~~/server/utils/higgsfield'

const REQ = 'd7e6c0f3-6699-4f6c-bb45-2ad7fd9158ff'
const fetchMock = vi.fn()
let body: Record<string, unknown> = {}
const headers: Record<string, unknown> = {}

beforeAll(() => {
  const g = globalThis as Record<string, unknown>
  g.createError = createError
  g.defineEventHandler = (fn: unknown) => fn
  g.readBody = async () => body
  g.setResponseHeader = (_e: unknown, k: string, v: unknown) => { headers[k] = v }
})

let route: (e: unknown) => Promise<unknown>
beforeAll(async () => {
  route = (await import('~~/server/api/connections/higgsfield.post')).default as unknown as typeof route
})

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
  for (const k of Object.keys(headers)) delete headers[k]
})

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } })

async function rejection(p: Promise<unknown>) {
  try { await p } catch (err) { return err as { statusCode: number; statusMessage: string } }
  throw new Error('expected a rejection')
}

describe('higgsfield submit body', () => {
  it('keeps the client and server option lists in step', () => {
    expect([...CLIENT_RATIOS]).toEqual([...HIGGSFIELD_ASPECT_RATIOS])
    expect([...CLIENT_DURATIONS]).toEqual([...HIGGSFIELD_VIDEO_DURATIONS])
  })

  it('builds a Soul image request and a Kling video request', () => {
    expect(higgsfieldSubmitBody('image', { prompt: ' a fox ', aspectRatio: '16:9' }))
      .toEqual({ kind: 'image', body: { prompt: 'a fox', num_images: 1, aspect_ratio: '16:9', resolution: '2K' } })
    expect(higgsfieldSubmitBody('video', { prompt: 'waves', duration: 10 }))
      .toEqual({ kind: 'video', body: { prompt: 'waves', duration: 10 } })
  })

  it('refuses what the models do not take', () => {
    expect(() => higgsfieldSubmitBody('audio', { prompt: 'x' })).toThrow()
    expect(() => higgsfieldSubmitBody('image', { prompt: '  ' })).toThrow('prompt')
    expect(() => higgsfieldSubmitBody('image', { prompt: 'x', aspectRatio: '7:3' })).toThrow('aspect')
    expect(() => higgsfieldSubmitBody('video', { prompt: 'x', duration: 7 })).toThrow('duration')
    expect(() => higgsfieldSubmitBody('image', { prompt: 'x'.repeat(2001) })).toThrow()
  })
})

describe('higgsfield status', () => {
  it('reads the output from images[] or video', () => {
    expect(normalizeHiggsfieldStatus({ status: 'completed', images: [{ url: 'https://cdn.example/a.png' }] }))
      .toMatchObject({ status: 'completed', mediaUrl: 'https://cdn.example/a.png', mediaKind: 'image', error: null })
    expect(normalizeHiggsfieldStatus({ status: 'completed', video: { url: 'https://cdn.example/v.mp4' } }))
      .toMatchObject({ status: 'completed', mediaKind: 'video' })
  })

  it('never reports completed without a usable https output', () => {
    expect(normalizeHiggsfieldStatus({ status: 'completed' })).toMatchObject({ status: 'failed' })
    expect(normalizeHiggsfieldStatus({ status: 'completed', images: [{ url: 'http://insecure/a.png' }] }).mediaUrl).toBeNull()
  })

  it('explains moderation and unknown states', () => {
    expect(normalizeHiggsfieldStatus({ status: 'nsfw' }).error).toMatch(/moderation/)
    expect(normalizeHiggsfieldStatus({ status: 'weird' }).status).toBe('failed')
  })
})

describe('/api/connections/higgsfield', () => {
  it('submits to the fixed model with the Key id:secret header', async () => {
    fetchMock.mockResolvedValue(json({ status: 'queued', request_id: REQ }))
    body = { op: 'submit', apiKey: 'kid', secret: 'ksec', kind: 'image', prompt: 'a fox' }
    expect(await route({})).toEqual({ requestId: REQ })
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('https://api.higgsfield.ai/higgsfield-ai/soul/standard')
    expect((init.headers as Record<string, string>).Authorization).toBe('Key kid:ksec')
  })

  it('needs both credential parts and a well-formed request id', async () => {
    body = { op: 'status', apiKey: 'kid', requestId: REQ }
    expect((await rejection(route({}))).statusCode).toBe(400)
    body = { op: 'status', apiKey: 'kid', secret: 'ksec', requestId: '../../admin' }
    expect((await rejection(route({}))).statusCode).toBe(400)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('reports status without leaking the output URL', async () => {
    fetchMock.mockResolvedValue(json({ status: 'completed', request_id: REQ, video: { url: 'https://cdn.example/v.mp4' } }))
    body = { op: 'status', apiKey: 'kid', secret: 'ksec', requestId: REQ }
    expect(await route({})).toEqual({ status: 'completed', mediaKind: 'video', error: null })
    expect(fetchMock.mock.calls[0]![0]).toBe(`https://api.higgsfield.ai/requests/${REQ}/status`)
  })

  it('downloads from the URL Higgsfield reported, as media', async () => {
    fetchMock
      .mockResolvedValueOnce(json({ status: 'completed', images: [{ url: 'https://cdn.example/a.png' }] }))
      .mockResolvedValueOnce(new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'content-type': 'image/png', 'content-length': '3' } }))
    body = { op: 'download', apiKey: 'kid', secret: 'ksec', requestId: REQ, url: 'https://evil.example/x' }
    const stream = await route({})
    expect(stream).toBeInstanceOf(ReadableStream)
    expect(fetchMock.mock.calls[1]![0]).toBe('https://cdn.example/a.png')
    expect(headers['content-type']).toBe('image/png')
  })

  it('refuses to download an unfinished request or a non-media file', async () => {
    fetchMock.mockResolvedValueOnce(json({ status: 'in_progress' }))
    body = { op: 'download', apiKey: 'kid', secret: 'ksec', requestId: REQ }
    expect((await rejection(route({}))).statusCode).toBe(409)

    fetchMock
      .mockResolvedValueOnce(json({ status: 'completed', images: [{ url: 'https://cdn.example/a.png' }] }))
      .mockResolvedValueOnce(new Response('<html>', { status: 200, headers: { 'content-type': 'text/html' } }))
    expect((await rejection(route({}))).statusCode).toBe(502)
  })

  it("passes Higgsfield's own reason through", async () => {
    fetchMock.mockResolvedValue(json({ detail: 'Not enough credits' }, 402))
    body = { op: 'submit', apiKey: 'kid', secret: 'ksec', kind: 'video', prompt: 'waves' }
    const err = await rejection(route({}))
    expect(err.statusCode).toBe(402)
    expect(err.statusMessage).toBe('Not enough credits')
  })
})
