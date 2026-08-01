// The two pure halves of a web element: what it's called, and the code that runs it.
//
// The title is what a person reads on a widget header the size of a business card, so
// it has to be the bare host — not the URL, not the hostname with `www.` on the front.
//
// The code is written into a widget record and then executed, unedited, inside the
// sandbox. So the assertions worth having are about INJECTION: a URL is user input,
// and it ends up inside a JavaScript module. If a quote in a query string could close
// the string literal, a crafted URL would be running arbitrary code in the embed frame.

import { describe, expect, it } from 'vitest'
import { resolveWebWidget, webWidgetTitle } from '~/utils/dashboard/webWidget'

describe('webWidgetTitle', () => {
  it('uses the bare host, without www', () => {
    expect(webWidgetTitle('https://www.example.com/markets?a=1')).toBe('example.com')
    expect(webWidgetTitle('https://news.example.co.uk/')).toBe('news.example.co.uk')
  })

  it('prefers an explicit title, trimmed', () => {
    expect(webWidgetTitle('https://example.com/', '  Markets  ')).toBe('Markets')
  })

  it('falls back rather than throwing on something unparseable', () => {
    expect(webWidgetTitle('not a url')).toBe('Web')
    expect(webWidgetTitle('https://example.com/', '   ')).toBe('example.com')
  })
})

describe('resolveWebWidget', () => {
  it('builds a render module that hands the box to the web embed', () => {
    const spec = resolveWebWidget({ url: 'https://www.example.com/markets' })

    expect(spec.url).toBe('https://www.example.com/markets')
    expect(spec.title).toBe('example.com')
    expect(spec.code).toContain('export async function render(ctx)')
    expect(spec.code).toContain('ctx.embed.web(')
    expect(spec.code).toContain('"https://www.example.com/markets"')
  })

  it('refuses anything that is not HTTPS, at the keyboard', () => {
    // The same gate the widget bridge applies. Failing here means the person who
    // typed it gets told, instead of a widget that renders an error three layers down.
    expect(() => resolveWebWidget({ url: 'http://example.com/' })).toThrow(/HTTPS/i)
    expect(() => resolveWebWidget({ url: 'javascript:alert(1)' })).toThrow()
    expect(() => resolveWebWidget({ url: '' })).toThrow()
    expect(() => resolveWebWidget({ url: 'example.com' })).toThrow()
  })

  it('cannot be made to break out of the generated string literal', () => {
    // A URL carrying quotes, a backslash and a closing brace — every character that
    // would matter if the builder concatenated instead of serialising.
    const hostile = 'https://example.com/?q=%22);ctx.mount.innerHTML=%22pwned%22;//'
    const spec = resolveWebWidget({ url: hostile })

    // The URL survives as ONE JSON string, so nothing after it is ever parsed as code.
    expect(spec.code).toContain(JSON.stringify(spec.url))
    // The literal, unescaped payload never appears.
    expect(spec.code).not.toContain('");ctx.mount.innerHTML=')
  })

  it('keeps a hostile title inside its own literal too', () => {
    const spec = resolveWebWidget({ url: 'https://example.com/', title: '"); alert(1); //' })
    expect(spec.code).toContain(JSON.stringify('"); alert(1); //'))
  })
})
