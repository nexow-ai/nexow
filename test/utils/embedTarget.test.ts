// Reading back what site a widget embeds, from its code.
//
// This is what stops the widgets panel showing a white rectangle for an embed
// widget: the host paints the site OVER the sandbox, so the capture (taken inside
// the sandbox) is of a hidden, empty document. A live widget's embed is known
// exactly from the runtime; an ARCHIVED entry has none, so its code is the only
// source left.
//
// The rule this pins is that a MISS IS SILENT: a widget that builds its URL at
// runtime is not recognised and falls back to the ordinary icon. Guessing a site
// from a widget that embeds nothing would put a wrong logo on a real capture.

import { describe, expect, it } from 'vitest'
import { embedUrlFromCode, faviconUrl, siteHost } from '~/utils/dashboard/embedTarget'
import { embedWidgetCode } from '~/utils/dashboard/embedWidget'

describe('embedUrlFromCode', () => {
  // The exact shape the "Embed a link" tile writes — the widget behind the blank
  // preview this whole path exists for.
  it('reads the starter embed widget back out of its own code', () => {
    const code = embedWidgetCode({ url: 'https://www.bloomberg.com/markets' })

    expect(embedUrlFromCode(code)).toBe('https://www.bloomberg.com/markets')
  })

  it('reads an inline ctx.embed.web / ctx.embed.media call', () => {
    expect(embedUrlFromCode(`await ctx.embed.web({ url: 'https://example.com/a', title: 'A' })`))
      .toBe('https://example.com/a')
    expect(embedUrlFromCode(`await ctx.embed.media({ "url": "https://youtu.be/xyz" })`))
      .toBe('https://youtu.be/xyz')
  })

  it('ignores a widget that embeds nothing', () => {
    expect(embedUrlFromCode(`ctx.mount.innerHTML = '<a href="https://example.com">x</a>'`)).toBeNull()
    expect(embedUrlFromCode('')).toBeNull()
    expect(embedUrlFromCode(undefined)).toBeNull()
  })

  // A URL assembled at runtime is not recoverable here, and a half-guess would be
  // worse than the icon fallback.
  it('ignores an embed whose URL is not a literal', () => {
    expect(embedUrlFromCode('await ctx.embed.web({ url: base + path })')).toBeNull()
  })

  // Only what a browser will actually load: the URL ends up in an <img src> and an
  // <iframe src>, so javascript:/data: must never come back out of here.
  it('accepts http(s) only', () => {
    expect(embedUrlFromCode(`ctx.embed.web({ url: "http://intranet.local/x" })`))
      .toBe('http://intranet.local/x')
    expect(embedUrlFromCode(`ctx.embed.web({ url: "javascript:alert(1)" })`)).toBeNull()
    expect(embedUrlFromCode(`ctx.embed.web({ url: "data:text/html,<b>x" })`)).toBeNull()
  })
})

describe('siteHost', () => {
  it('names the site the way a person would', () => {
    expect(siteHost('https://www.bloomberg.com/markets')).toBe('bloomberg.com')
    expect(siteHost('https://sub.example.co.uk/a/b?c=d')).toBe('sub.example.co.uk')
  })

  it('gives back what it was handed when that is not a URL', () => {
    expect(siteHost('not a url')).toBe('not a url')
  })
})

describe('faviconUrl', () => {
  it('guesses the site\'s own icon from its origin', () => {
    expect(faviconUrl('https://www.bloomberg.com/markets/rates')).toBe('https://www.bloomberg.com/favicon.ico')
  })

  it('has nothing to guess for a non-http URL', () => {
    expect(faviconUrl('device:camera')).toBeNull()
    expect(faviconUrl('nonsense')).toBeNull()
  })
})
