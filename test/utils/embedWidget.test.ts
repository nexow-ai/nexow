// The empty-hero "Insert website" tile's pure half: normalizing what a person
// types, validating it the same way the runtime will, and building the starter
// module. Kept out of the component so all three are testable without mounting it.

import { describe, expect, it } from 'vitest'
import { embedWidgetCode, embedWidgetTitle, normalizeEmbedUrl, parseEmbedUrl } from '~/utils/dashboard/embedWidget'

describe('normalizeEmbedUrl', () => {
  it('fills in https for a bare host', () => {
    expect(normalizeEmbedUrl('example.com')).toBe('https://example.com')
    expect(normalizeEmbedUrl('  example.com/markets  ')).toBe('https://example.com/markets')
  })

  it('leaves an explicit scheme alone, including http', () => {
    expect(normalizeEmbedUrl('https://example.com')).toBe('https://example.com')
    expect(normalizeEmbedUrl('http://example.com')).toBe('http://example.com')
  })

  it('returns empty for empty input', () => {
    expect(normalizeEmbedUrl('')).toBe('')
    expect(normalizeEmbedUrl('   ')).toBe('')
  })
})

describe('parseEmbedUrl', () => {
  it('accepts a bare host, upgraded to https', () => {
    expect(parseEmbedUrl('example.com')).toBe('https://example.com/')
  })

  it('accepts an explicit https URL', () => {
    expect(parseEmbedUrl('https://example.com/markets')).toBe('https://example.com/markets')
  })

  it('refuses http — the runtime only embeds https', () => {
    expect(parseEmbedUrl('http://example.com')).toBeNull()
  })

  it('refuses anything unparseable, without throwing', () => {
    expect(parseEmbedUrl('not a url')).toBeNull()
    expect(parseEmbedUrl('')).toBeNull()
    expect(parseEmbedUrl('javascript:alert(1)')).toBeNull()
  })
})

describe('embedWidgetTitle', () => {
  it('uses the bare host, without www', () => {
    expect(embedWidgetTitle('https://www.example.com/markets')).toBe('example.com')
  })
})

describe('embedWidgetCode', () => {
  it('serialises the url/title as one JSON literal — no way to break out of it', () => {
    const hostile = 'https://example.com/?q=%22);ctx.mount.innerHTML=%22pwned%22;//'
    const code = embedWidgetCode({ url: hostile })
    expect(code).toContain(JSON.stringify(hostile))
    expect(code).not.toContain('");ctx.mount.innerHTML=')
  })

  it('tries the media embed first, falling back to the web embed', () => {
    const code = embedWidgetCode({ url: 'https://example.com/' })
    expect(code).toContain('ctx.embed.media(embed)')
    expect(code).toContain('ctx.embed.web(embed)')
  })
})
