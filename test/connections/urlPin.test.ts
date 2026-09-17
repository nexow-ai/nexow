// @vitest-environment node
// Pinning an endpoint by URL — the parser and the id round-trip.
//
// The parser is the only thing standing between a paste and a pin the rest of the app
// then carries around, so its edges matter more than its happy path: a pin that cannot
// be called back out of its id is a row the user can see and never remove.

import { describe, it, expect } from 'vitest'
import {
  MAX_PIN_URL,
  URL_PIN_PREFIX,
  isUrlPin,
  parseWidgetUrl,
  urlPinHost,
  urlPinId,
  urlPinNote,
  urlPinUrl
} from '~/connections/urlPin'

describe('parseWidgetUrl', () => {
  it('accepts an https URL and keeps its path and query', () => {
    expect(parseWidgetUrl('https://api.frankfurter.app/latest?from=EUR'))
      .toBe('https://api.frankfurter.app/latest?from=EUR')
  })

  it('assumes https for a scheme-less paste, because that is how people paste', () => {
    expect(parseWidgetUrl('api.frankfurter.app/latest')).toBe('https://api.frankfurter.app/latest')
    expect(parseWidgetUrl('  api.frankfurter.app  ')).toBe('https://api.frankfurter.app/')
  })

  it('refuses everything that is not a callable https endpoint', () => {
    // http would be blocked downstream anyway; these two are not endpoints at all.
    expect(parseWidgetUrl('http://api.frankfurter.app')).toBeNull()
    expect(parseWidgetUrl('javascript:alert(1)')).toBeNull()
    expect(parseWidgetUrl('data:text/html,hi')).toBeNull()
    // A host with no dot is a typo or a loopback name — the proxy refuses both.
    expect(parseWidgetUrl('localhost:3000')).toBeNull()
    expect(parseWidgetUrl('https://localhost/x')).toBeNull()
    expect(parseWidgetUrl('')).toBeNull()
    expect(parseWidgetUrl('   ')).toBeNull()
    expect(parseWidgetUrl('not a url at all')).toBeNull()
    // Past the ceiling the open-HTTP proxy would reject anyway.
    expect(parseWidgetUrl(`https://x.example/${'a'.repeat(MAX_PIN_URL)}`)).toBeNull()
  })
})

describe('the pin id', () => {
  it('round-trips the URL it was built from', () => {
    const url = parseWidgetUrl('api.example.com/v1/items?x=1')!
    const id = urlPinId(url)
    expect(id.startsWith(URL_PIN_PREFIX)).toBe(true)
    expect(isUrlPin(id)).toBe(true)
    expect(urlPinUrl(id)).toBe(url)
    expect(urlPinHost(id)).toBe('api.example.com')
  })

  it('is not confused with a venue id or a public-API pin', () => {
    expect(isUrlPin('oanda')).toBe(false)
    expect(isUrlPin('public_apis:cat-facts@catfact.ninja')).toBe(false)
    // …and reading one as a URL yields nothing rather than a bogus endpoint.
    expect(urlPinUrl('oanda')).toBe('')
  })

  it('names the one call that works inside the sandbox', () => {
    // A model handed a bare URL reaches for fetch(), which connect-src blocks — the
    // note is what stops a build turn producing a widget that cannot load.
    const note = urlPinNote('https://api.example.com/v1')
    expect(note).toContain('ctx.data.http')
    expect(note).toContain('https://api.example.com/v1')
    expect(note).toMatch(/never with fetch/i)
  })
})
