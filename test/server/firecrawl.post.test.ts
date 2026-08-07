// @vitest-environment node
//
// Unit tests for the Firecrawl scrape proxy `server/api/connections/firecrawl.post.ts`.
// Same harness shape as clickhouse.post.test.ts: a Nitro h3 handler depending on
// auto-imported globals (`defineEventHandler`, `readBody`, `createError`, `$fetch`),
// installed on `globalThis` before the handler is dynamically imported.

import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest'
import { createError, defineEventHandler } from 'h3'

let bodyToReturn: unknown
const fetchMock = vi.fn()

beforeAll(() => {
  const g = globalThis as Record<string, unknown>
  g.defineEventHandler = defineEventHandler
  g.createError = createError
  g.readBody = vi.fn(async () => bodyToReturn)
  g.$fetch = fetchMock
})

type Handler = (event: unknown) => Promise<unknown>
let handler: Handler

beforeAll(async () => {
  const mod = await import('~~/server/api/connections/firecrawl.post')
  handler = mod.default as unknown as Handler
})

beforeEach(() => {
  fetchMock.mockReset()
  bodyToReturn = undefined
})

const fakeEvent = () => ({}) as unknown

describe('POST /api/connections/firecrawl', () => {
  it('scrapes a URL: POSTs to the fixed Firecrawl host with a Bearer header and the sanitized formats', async () => {
    bodyToReturn = { apiKey: 'fc-key', url: 'https://example.com/pricing', formats: ['markdown', 'links'] }
    fetchMock.mockResolvedValueOnce({
      success: true,
      data: { markdown: '# Pricing', links: ['https://example.com/a'], metadata: { title: 'Pricing', url: 'https://example.com/pricing' } }
    })

    const res = await handler(fakeEvent())
    expect(res).toEqual({
      markdown: '# Pricing',
      links: ['https://example.com/a'],
      metadata: { title: 'Pricing', url: 'https://example.com/pricing' }
    })

    const [url, opts] = fetchMock.mock.calls[0] as [string, { method: string; headers: Record<string, string>; body: unknown }]
    expect(url).toBe('https://api.firecrawl.dev/v2/scrape')
    expect(opts.method).toBe('POST')
    expect(opts.headers.Authorization).toBe('Bearer fc-key')
    expect(opts.headers['Content-Type']).toBe('application/json')
    expect(opts.body).toEqual({ url: 'https://example.com/pricing', formats: ['markdown', 'links'], onlyMainContent: true })
  })

  it('defaults to markdown-only formats and onlyMainContent: true when omitted', async () => {
    bodyToReturn = { apiKey: 'fc-key', url: 'https://example.com' }
    fetchMock.mockResolvedValueOnce({ success: true, data: { markdown: 'hi' } })
    await handler(fakeEvent())
    const [, opts] = fetchMock.mock.calls[0] as [string, { body: { formats: string[]; onlyMainContent: boolean } }]
    expect(opts.body.formats).toEqual(['markdown'])
    expect(opts.body.onlyMainContent).toBe(true)
  })

  it('honors an explicit onlyMainContent: false', async () => {
    bodyToReturn = { apiKey: 'fc-key', url: 'https://example.com', onlyMainContent: false }
    fetchMock.mockResolvedValueOnce({ success: true, data: { markdown: 'hi' } })
    await handler(fakeEvent())
    const [, opts] = fetchMock.mock.calls[0] as [string, { body: { onlyMainContent: boolean } }]
    expect(opts.body.onlyMainContent).toBe(false)
  })

  it('strips a disallowed format (e.g. screenshot) and falls back to markdown if nothing valid remains', async () => {
    bodyToReturn = { apiKey: 'fc-key', url: 'https://example.com', formats: ['screenshot', 'json'] }
    fetchMock.mockResolvedValueOnce({ success: true, data: { markdown: 'hi' } })
    await handler(fakeEvent())
    const [, opts] = fetchMock.mock.calls[0] as [string, { body: { formats: string[] } }]
    expect(opts.body.formats).toEqual(['markdown'])
  })

  it('caps oversized markdown/html and truncates the links array', async () => {
    bodyToReturn = { apiKey: 'fc-key', url: 'https://example.com', formats: ['markdown', 'links'] }
    const bigMarkdown = 'x'.repeat(400_000)
    const manyLinks = Array.from({ length: 600 }, (_, i) => `https://example.com/${i}`)
    fetchMock.mockResolvedValueOnce({ success: true, data: { markdown: bigMarkdown, links: manyLinks } })
    const res = await handler(fakeEvent()) as { markdown: string; links: string[] }
    expect(res.markdown.length).toBe(300_000)
    expect(res.links.length).toBe(500)
  })

  it('rejects a missing API key before any network call', async () => {
    bodyToReturn = { url: 'https://example.com' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 400 })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects a missing or non-https url before any network call', async () => {
    bodyToReturn = { apiKey: 'fc-key', url: '' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 400 })
    bodyToReturn = { apiKey: 'fc-key', url: 'http://example.com' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 400 })
    bodyToReturn = { apiKey: 'fc-key', url: 'not-a-url' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 400 })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('surfaces an upstream Firecrawl error body', async () => {
    bodyToReturn = { apiKey: 'fc-bad-key', url: 'https://example.com' }
    fetchMock.mockRejectedValueOnce({ statusCode: 401, data: { error: 'Invalid API key' } })
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 401, statusMessage: 'Invalid API key' })
  })

  it('surfaces success:false as a 502 even on an HTTP 200', async () => {
    bodyToReturn = { apiKey: 'fc-key', url: 'https://example.com' }
    fetchMock.mockResolvedValueOnce({ success: false, error: 'Could not render page' })
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 502, statusMessage: 'Could not render page' })
  })
})
