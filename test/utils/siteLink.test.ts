// What a link clicked inside a widget means. The app/site split is the
// security-critical one: codegen asks the model for `/${username}` profile links,
// and our own origin must never reach the embed layer.

import { describe, expect, it } from 'vitest'
import { canonicalSiteUrl, classifySiteLink } from '~/utils/dashboard/siteLink'

const APP = 'https://nexow.ai'

describe('classifySiteLink', () => {
  it('opens an external https link as a site', () => {
    const r = classifySiteLink('https://example.com/markets', APP)
    expect(r).toMatchObject({ kind: 'site', url: 'https://example.com/markets', title: 'example.com' })
  })

  it('accepts a bare host, upgraded to https', () => {
    expect(classifySiteLink('example.com/x', APP)).toMatchObject({ kind: 'site', url: 'https://example.com/x' })
  })

  it('adopts https for a protocol-relative href', () => {
    expect(classifySiteLink('//example.com/x', APP)).toMatchObject({ kind: 'site', url: 'https://example.com/x' })
  })

  it('routes a relative href in-app — the widgetPrompt profile-link case', () => {
    expect(classifySiteLink('/alice', APP)).toEqual({ kind: 'app', path: '/alice' })
    expect(classifySiteLink('/alice?tab=posts#top', APP)).toEqual({ kind: 'app', path: '/alice?tab=posts#top' })
  })

  it('routes an ABSOLUTE link to our own origin in-app, never as an embed', () => {
    // Embedding our own origin is a privilege escalation the embed layer refuses;
    // catching it here turns a hard refusal into a useful navigation.
    expect(classifySiteLink('https://nexow.ai/alice', APP)).toEqual({ kind: 'app', path: '/alice' })
    expect(classifySiteLink('nexow.ai/alice', APP)).toEqual({ kind: 'app', path: '/alice' })
  })

  it('never intercepts an in-page anchor — widget tab UIs depend on it', () => {
    expect(classifySiteLink('#', APP)).toEqual({ kind: 'ignore', reason: 'hash' })
    expect(classifySiteLink('#tab-2', APP)).toEqual({ kind: 'ignore', reason: 'hash' })
  })

  it('swallows unopenable schemes', () => {
    for (const href of ['javascript:alert(1)', 'data:text/html,x', 'blob:abc', 'about:blank', 'file:///etc/passwd']) {
      expect(classifySiteLink(href, APP)).toEqual({ kind: 'ignore', reason: 'scheme' })
    }
  })

  it('hands mailto/tel to the OS', () => {
    expect(classifySiteLink('mailto:a@b.com', APP)).toEqual({ kind: 'external', href: 'mailto:a@b.com' })
    expect(classifySiteLink('tel:+34600000000', APP)).toEqual({ kind: 'external', href: 'tel:+34600000000' })
  })

  it('hands http to a real tab rather than silently upgrading it', () => {
    expect(classifySiteLink('http://example.com', APP)).toEqual({ kind: 'external', href: 'http://example.com' })
  })

  it('routes in-app even when the app itself is on http — the dev-server case', () => {
    // The own-origin check has to beat the http rule, or every in-app link on a
    // local dev server escapes to a browser tab.
    const dev = 'http://localhost:3000'
    expect(classifySiteLink('http://localhost:3000/alice', dev)).toEqual({ kind: 'app', path: '/alice' })
  })

  it('ignores empty, dot-relative and non-hostname hrefs', () => {
    expect(classifySiteLink('', APP)).toEqual({ kind: 'ignore', reason: 'empty' })
    expect(classifySiteLink('   ', APP)).toEqual({ kind: 'ignore', reason: 'empty' })
    expect(classifySiteLink('./next', APP)).toEqual({ kind: 'ignore', reason: 'unparseable' })
    expect(classifySiteLink('../up', APP)).toEqual({ kind: 'ignore', reason: 'unparseable' })
    expect(classifySiteLink('readme', APP)).toEqual({ kind: 'ignore', reason: 'unparseable' })
  })
})

describe('canonicalSiteUrl', () => {
  it('keeps the fragment on the url but drops it from the key', () => {
    const r = canonicalSiteUrl('https://example.com/post#section')
    expect(r?.url).toBe('https://example.com/post#section')
    expect(r?.key).toBe('https://example.com/post')
  })

  it('strips campaign params from both', () => {
    const r = canonicalSiteUrl('https://example.com/a?utm_source=x&utm_medium=y&id=7&fbclid=z')
    expect(r?.url).toBe('https://example.com/a?id=7')
    expect(r?.key).toBe('https://example.com/a?id=7')
  })

  it('dedupes www., trailing slashes and query order onto one key', () => {
    const a = canonicalSiteUrl('https://www.example.com/news/?b=2&a=1')
    const b = canonicalSiteUrl('https://example.com/news?a=1&b=2')
    expect(a?.key).toBe(b?.key)
    expect(a?.key).toBe('https://example.com/news?a=1&b=2')
  })

  it('dedupes a bare origin with and without its trailing slash', () => {
    expect(canonicalSiteUrl('https://example.com')?.key).toBe('https://example.com')
    expect(canonicalSiteUrl('https://example.com/')?.key).toBe('https://example.com')
  })

  it('refuses anything parseEmbedUrl refuses', () => {
    expect(canonicalSiteUrl('http://example.com')).toBeNull()
    expect(canonicalSiteUrl('not a url')).toBeNull()
  })
})
