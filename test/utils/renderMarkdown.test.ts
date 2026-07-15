// @vitest-environment node
import { describe, it, expect, vi } from 'vitest'
import { renderMarkdownHtml } from '~/components/code/renderMarkdown.client'

vi.mock('~/components/code/highlight.client', () => ({
  highlightCodeHtml: vi.fn(async (code: string) =>
    `<pre class="shiki"><code><span class="line">${code}</span></code></pre>`
  )
}))

describe('renderMarkdownHtml', () => {
  it('highlights fenced code blocks', async () => {
    const html = await renderMarkdownHtml('Intro\n\n```js\nconst a = 1\n```\n')
    expect(html).toContain('class="shiki')
    expect(html).toContain('const a = 1')
    expect(html).toContain('<p>Intro</p>')
  })
})
