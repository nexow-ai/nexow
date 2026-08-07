// @vitest-environment nuxt
//
// Defense-in-depth scrub for the MarkdownView v-html sink (#58): neutralises the
// script/handler/javascript:-URL vectors while preserving the safe HTML the bundled
// connection docs rely on (tables, links, code). Needs a DOM, hence the nuxt env.

import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { sanitizeDocHtml } from '~/utils/security/sanitizeDocHtml'

describe('sanitizeDocHtml', () => {
  it('removes <script> elements', () => {
    const out = sanitizeDocHtml('<p>hi</p><script>alert(1)</script>')
    expect(out).toContain('<p>hi</p>')
    expect(out.toLowerCase()).not.toContain('<script')
  })

  it('strips inline event handlers', () => {
    const out = sanitizeDocHtml('<img src="x" onerror="alert(1)">')
    expect(out.toLowerCase()).not.toContain('onerror')
  })

  it('drops javascript: URLs (including obfuscated ones) but keeps normal links', () => {
    const evil = sanitizeDocHtml('<a href="javascript:alert(1)">x</a>')
    expect(evil.toLowerCase()).not.toContain('javascript:')
    const obfuscated = sanitizeDocHtml('<a href="java\tscript:alert(1)">x</a>')
    expect(obfuscated.toLowerCase()).not.toContain('javascript:')
    const safe = sanitizeDocHtml('<a href="https://oanda.com/docs">x</a>')
    expect(safe).toContain('https://oanda.com/docs')
  })

  it('preserves the raw table markup the bundled OANDA docs use', () => {
    const table =
      '<table class="parameter_table"><tbody><tr><th>Type</th><td>string</td></tr></tbody></table>'
    const out = sanitizeDocHtml(table)
    expect(out).toContain('<table')
    expect(out).toContain('parameter_table')
    expect(out).toContain('<td>string</td>')
  })

  it('removes <iframe>/<object>/<embed>', () => {
    const out = sanitizeDocHtml('<iframe src="evil"></iframe><object></object><embed>')
    expect(out.toLowerCase()).not.toMatch(/<(iframe|object|embed)/)
  })
})

// The SSR half. `ssr: true` is the default (only '/' and '/share' opt out), and
// MarkdownBody has an explicit import.meta.server branch that pipes this into a
// v-html sink — so the no-DOM path is baked into HTML that ships to browsers. It
// used to return its input untouched, i.e. the scrub was a no-op exactly there.
describe('sanitizeDocHtml without a DOM (SSR / Workers)', () => {
  beforeEach(() => {
    vi.stubGlobal('DOMParser', undefined)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('still removes script elements and their contents', () => {
    const out = sanitizeDocHtml('<p>hi</p><script>alert(1)</script><SCRIPT SRC="x.js"></SCRIPT>')
    expect(out).toContain('<p>hi</p>')
    expect(out.toLowerCase()).not.toContain('<script')
    expect(out).not.toContain('alert(1)')
  })

  it('still strips inline event handlers', () => {
    const out = sanitizeDocHtml('<img src="x" onerror="alert(1)"><div ONCLICK=alert(2)>y</div>')
    expect(out.toLowerCase()).not.toContain('onerror')
    expect(out.toLowerCase()).not.toContain('onclick')
    expect(out).toContain('src="x"')
  })

  it('still drops javascript: URLs, including obfuscated ones, and keeps normal links', () => {
    expect(sanitizeDocHtml('<a href="javascript:alert(1)">x</a>').toLowerCase()).not.toContain('javascript:')
    expect(sanitizeDocHtml("<a href='java\tscript:alert(1)'>x</a>").toLowerCase()).not.toContain('script:')
    expect(sanitizeDocHtml('<a href="https://oanda.com/docs">x</a>')).toContain('https://oanda.com/docs')
  })

  it('still removes framing and document-semantics elements', () => {
    const out = sanitizeDocHtml('<iframe src="evil"></iframe><object></object><embed><base href="//evil">')
    expect(out.toLowerCase()).not.toMatch(/<(iframe|object|embed|base)/)
  })

  it('preserves the safe markup the bundled docs rely on', () => {
    const table = '<table class="parameter_table"><tbody><tr><th>Type</th><td>string</td></tr></tbody></table>'
    const out = sanitizeDocHtml(table)
    expect(out).toContain('parameter_table')
    expect(out).toContain('<td>string</td>')
  })
})
