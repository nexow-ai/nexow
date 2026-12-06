// @vitest-environment node
//
// safeMarked is what server-rendered pages use for untrusted markdown (no DOM there, so the
// sanitizeDocHtml second layer is only a regex). It alone must keep the output inert.

import { describe, it, expect } from 'vitest'
import { safeMarked, safeMarkdownHref } from '~/utils/security/safeMarkdown'

const render = (src: string) => safeMarked.parse(src) as string

describe('safeMarked', () => {
  it('escapes block and inline raw HTML', () => {
    const html = render('<div onclick="x()">block</div>\n\nhi <img src=x onerror=alert(1)>')

    expect(html).not.toMatch(/<(div|img)\b/i)
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
  })

  it('keeps markdown formatting and code', () => {
    const html = render('# T\n\n**b** `<i>`\n\n```html\n<b>x</b>\n```')

    expect(html).toContain('<h1')
    expect(html).toContain('<strong>b</strong>')
    expect(html).toContain('&lt;b&gt;x&lt;/b&gt;')
  })

  it('neutralises unsafe link and image targets, including reference links', () => {
    const html = render('[a](javascript&#58;alert(1)) ![i](javascript:x) [r][ref]\n\n[ref]: JAVASCRIPT:y')

    expect(html).not.toMatch(/javascript/i)
    expect(html.match(/(href|src)="#"/g)).toHaveLength(3)
  })
})

describe('safeMarkdownHref', () => {
  it.each([
    ['https://x.dev/a', 'https://x.dev/a'],
    ['http://x.dev', 'http://x.dev'],
    ['mailto:a@b.co', 'mailto:a@b.co'],
    ['//cdn.x.dev/a.png', '//cdn.x.dev/a.png'],
    ['assets/a.png', 'assets/a.png'],
    ['/docs/a?x=1&y=2', '/docs/a?x=1&y=2'],
    ['#top', '#top'],
    ['javascript:alert(1)', '#'],
    [' \tjava\nscript:alert(1)', '#'],
    ['javascript&#58;alert(1)', '#'],
    ['&#106;avascript:alert(1)', '#'],
    ['data:text/html,x', '#'],
    ['vbscript:x', '#'],
    ['file:///etc/passwd', '#']
  ])('%j → %j', (input, expected) => {
    expect(safeMarkdownHref(input)).toBe(expected)
  })
})
