// @vitest-environment node
//
// Pure-logic tests for the Firecrawl connector: the result mapper (client
// adapter) and the format allow-list + URL validator + content cap + error
// mapper (server util). No network — the proxy round-trip is covered in
// test/server/firecrawl.post.test.ts.

import { describe, it, expect } from 'vitest'
import { mapFirecrawlResult } from '~/connections/providers/firecrawl'
import {
  capFirecrawlContent,
  firecrawlError,
  firecrawlTargetUrl,
  sanitizeFirecrawlFormats
} from '~~/server/utils/firecrawl'

describe('mapFirecrawlResult', () => {
  it('maps markdown + metadata into a normalized ScrapeResult', () => {
    const raw = {
      markdown: '# Pricing\n\n$9/mo',
      metadata: { title: 'Pricing', description: 'Plans', url: 'https://example.com/pricing', sourceURL: 'https://example.com/pricing' }
    }
    expect(mapFirecrawlResult(raw, 'https://example.com/pricing')).toEqual({
      provider: 'firecrawl',
      url: 'https://example.com/pricing',
      title: 'Pricing',
      description: 'Plans',
      markdown: '# Pricing\n\n$9/mo',
      html: undefined,
      links: undefined
    })
  })

  it('takes the first entry when title/description is an array', () => {
    const raw = { metadata: { title: ['Pricing', 'Alt title'], description: ['Plans', 'Alt desc'] } }
    const mapped = mapFirecrawlResult(raw, 'https://example.com')
    expect(mapped.title).toBe('Pricing')
    expect(mapped.description).toBe('Plans')
  })

  it('falls back to the requested URL when metadata carries none', () => {
    expect(mapFirecrawlResult({ markdown: 'hi' }, 'https://example.com/x').url).toBe('https://example.com/x')
  })

  it('prefers metadata.url over metadata.sourceURL', () => {
    const raw = { metadata: { url: 'https://example.com/final', sourceURL: 'https://example.com/original' } }
    expect(mapFirecrawlResult(raw, 'https://example.com/original').url).toBe('https://example.com/final')
  })

  it('passes through links and html only when present', () => {
    const raw = { links: ['https://a.example', 'https://b.example'], html: '<p>hi</p>' }
    const mapped = mapFirecrawlResult(raw, 'https://example.com')
    expect(mapped.links).toEqual(['https://a.example', 'https://b.example'])
    expect(mapped.html).toBe('<p>hi</p>')
  })

  it('handles a null/undefined raw response', () => {
    expect(mapFirecrawlResult(null, 'https://example.com')).toEqual({
      provider: 'firecrawl',
      url: 'https://example.com',
      title: undefined,
      description: undefined,
      markdown: undefined,
      html: undefined,
      links: undefined
    })
  })
})

describe('sanitizeFirecrawlFormats', () => {
  it('keeps only the allowed formats, deduped, in the order given', () => {
    expect(sanitizeFirecrawlFormats(['links', 'markdown', 'links', 'html'])).toEqual(['links', 'markdown', 'html'])
  })

  it('strips a disallowed format (screenshot, json, actions objects)', () => {
    expect(sanitizeFirecrawlFormats(['markdown', 'screenshot', { type: 'json', prompt: 'x' }])).toEqual(['markdown'])
  })

  it('defaults to markdown-only when empty, invalid, or absent', () => {
    expect(sanitizeFirecrawlFormats(undefined)).toEqual(['markdown'])
    expect(sanitizeFirecrawlFormats([])).toEqual(['markdown'])
    expect(sanitizeFirecrawlFormats(['screenshot'])).toEqual(['markdown'])
    expect(sanitizeFirecrawlFormats('markdown')).toEqual(['markdown'])
  })
})

describe('firecrawlTargetUrl', () => {
  it('accepts and normalizes a well-formed https URL', () => {
    expect(firecrawlTargetUrl('https://example.com/pricing')).toBe('https://example.com/pricing')
  })

  it('rejects a missing, malformed, or non-https URL', () => {
    expect(() => firecrawlTargetUrl('')).toThrow(/required/i)
    expect(() => firecrawlTargetUrl('not-a-url')).toThrow(/full URL/i)
    expect(() => firecrawlTargetUrl('http://example.com')).toThrow(/https/i)
    expect(() => firecrawlTargetUrl('ftp://example.com')).toThrow(/https/i)
  })
})

describe('capFirecrawlContent', () => {
  it('leaves small content untouched', () => {
    const data = { markdown: 'short', links: ['https://a.example'] }
    expect(capFirecrawlContent(data)).toEqual(data)
  })

  it('truncates markdown/html past the cap and links past the count cap', () => {
    const bigText = 'x'.repeat(300_001)
    const manyLinks = Array.from({ length: 501 }, (_, i) => `https://example.com/${i}`)
    const capped = capFirecrawlContent({ markdown: bigText, html: bigText, links: manyLinks })
    expect(capped.markdown!.length).toBe(300_000)
    expect(capped.html!.length).toBe(300_000)
    expect(capped.links!.length).toBe(500)
  })

  it('leaves absent fields absent', () => {
    expect(capFirecrawlContent({})).toEqual({ markdown: undefined, html: undefined, links: undefined })
  })
})

describe('firecrawlError', () => {
  it('prefers the upstream JSON error body', () => {
    expect(firecrawlError({ statusCode: 401, data: { error: 'Invalid API key' } })).toEqual({
      statusCode: 401,
      statusMessage: 'Invalid API key'
    })
  })

  it('falls back to the thrown message, then a generic message, defaulting to 502', () => {
    expect(firecrawlError({ statusCode: 500, message: 'network reset' })).toEqual({
      statusCode: 500,
      statusMessage: 'network reset'
    })
    expect(firecrawlError({})).toEqual({ statusCode: 502, statusMessage: 'Firecrawl request failed' })
  })

  it('caps a very long error message', () => {
    const longError = 'x'.repeat(400)
    expect(firecrawlError({ statusCode: 400, data: { error: longError } }).statusMessage.length).toBe(300)
  })
})
