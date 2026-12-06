// Markdown (or raw code) with highlighted fenced blocks — shared by docs, Copilot
// answers and widget/agent chat replies. Two things carry weight:
//
//   * IT SANITIZES. The source is model output or a fetched doc, so the rendered
//     HTML is untrusted; a <script> or an onerror handler surviving the render
//     would be an XSS in every one of those surfaces.
//   * A WHOLE-BLOB OF CODE IS NOT PROSE. A reply that is nothing but code renders
//     through CodeBlock instead, so it gets a language and a copy button rather
//     than being mangled into paragraphs.

import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import MarkdownBody from '~/components/code/MarkdownBody.vue'

const mount = (props: { source: string, active?: boolean, trusted?: boolean }) =>
  mountSuspended(MarkdownBody, { props, global: { stubs: { CodeBlock: true } } })

const codeBlock = (w: Awaited<ReturnType<typeof mount>>) => w.findComponent({ name: 'CodeBlock' })
const prose = (w: Awaited<ReturnType<typeof mount>>) => w.find('.md-body')

describe('MarkdownBody', () => {
  describe('prose', () => {
    it('renders markdown as HTML', async () => {
      const wrapper = await mount({ source: '# Title\n\nSome **bold** text.' })

      expect(prose(wrapper).html()).toContain('<h1')
      expect(prose(wrapper).html()).toContain('<strong>')
    })

    it('renders lists and links', async () => {
      const wrapper = await mount({ source: '- one\n- two\n\n[docs](https://example.com)' })

      expect(prose(wrapper).html()).toContain('<li>')
      expect(prose(wrapper).html()).toContain('href="https://example.com"')
    })

    it('renders nothing for an empty or blank source', async () => {
      const empty = await mount({ source: '' })
      expect(empty.find('.md-body > div').exists()).toBe(false)

      const blank = await mount({ source: '   \n  ' })
      expect(blank.find('.md-body > div').exists()).toBe(false)
    })
  })

  // The source is model output or a fetched doc — untrusted in every caller.
  describe('sanitizing', () => {
    // Raw HTML in untrusted markdown is shown as text, never parsed into elements.
    it('shows a script tag as inert text', async () => {
      const wrapper = await mount({ source: 'Hello\n\n<script>alert(1)</script>' })

      expect(prose(wrapper).find('script').exists()).toBe(false)
      expect(prose(wrapper).text()).toContain('<script>alert(1)</script>')
    })

    it('never creates an element from inline HTML', async () => {
      const wrapper = await mount({ source: 'hi <img src="x" onerror="alert(1)"> <svg onload="alert(1)"></svg>' })

      expect(prose(wrapper).find('img').exists()).toBe(false)
      expect(prose(wrapper).find('svg').exists()).toBe(false)
    })

    it.each([
      '[click](javascript:alert(1))',
      '[click](JaVaScRiPt:alert(1))',
      '[click](javascript&#58;alert(1))',
      '[click](&#106;avascript:alert(1))',
      '[click](<java\tscript:alert(1)>)',
      '[click](data:text/html,<script>alert(1)</script>)',
      '[click](vbscript:msgbox(1))'
    ])('neutralises the link in %s', async (source) => {
      const wrapper = await mount({ source })

      expect(prose(wrapper).find('a').attributes('href')).toBe('#')
    })

    it('keeps http(s), mailto and relative links', async () => {
      const wrapper = await mount({ source: '[a](https://x.dev/p?q=1) [b](mailto:a@b.co) [c](docs/api.md) [d](#top)' })

      expect(prose(wrapper).findAll('a').map((a) => a.attributes('href'))).toEqual(['https://x.dev/p?q=1', 'mailto:a@b.co', 'docs/api.md', '#top'])
    })

    it('renders raw HTML only for trusted (bundled) docs', async () => {
      const source = '<table><tr><td>cell</td></tr></table>'

      expect((await mount({ source })).find('table').exists()).toBe(false)
      expect((await mount({ source, trusted: true })).find('table').exists()).toBe(true)
    })
  })

  describe('a raw code blob', () => {
    // A reply that is nothing but code should get a language and a copy button,
    // not be run through a markdown parser that will mangle it.
    it('renders through CodeBlock instead of as prose', async () => {
      const source = [
        'export function render(ctx) {',
        '  const el = document.createElement("div")',
        '  el.textContent = "hi"',
        '  return el',
        '}'
      ].join('\n')
      const wrapper = await mount({ source })

      expect(codeBlock(wrapper).exists()).toBe(true)
      expect(codeBlock(wrapper).props('code')).toBe(source)
      expect(prose(wrapper).exists()).toBe(false)
    })

    it('tells CodeBlock what language it guessed', async () => {
      const wrapper = await mount({
        source: 'const a = 1\nfunction b() { return a }\nexport default b\n'
      })

      expect(codeBlock(wrapper).props('language')).toBeTruthy()
    })

    it('leaves ordinary prose alone', async () => {
      const wrapper = await mount({ source: 'This explains what the widget does.' })

      expect(codeBlock(wrapper).exists()).toBe(false)
      expect(prose(wrapper).exists()).toBe(true)
    })
  })

  // The caret is the "still streaming" tell on a chat reply; leaving it up after
  // the turn ends reads as a stalled response.
  describe('the streaming caret', () => {
    it('appears only while the reply is still arriving', async () => {
      const streaming = await mount({ source: 'Thinking', active: true })
      expect(streaming.find('.md-caret').exists()).toBe(true)

      const settled = await mount({ source: 'Thinking' })
      expect(settled.find('.md-caret').exists()).toBe(false)
    })

    it('is hidden from assistive tech', async () => {
      const wrapper = await mount({ source: 'Thinking', active: true })

      expect(wrapper.find('.md-caret').attributes('aria-hidden')).toBe('true')
    })
  })

  // Chat replies stream: the same component is re-fed a growing string, so the
  // rendered HTML has to follow rather than freeze on the first value.
  it('re-renders as the source grows', async () => {
    const wrapper = await mount({ source: 'One' })
    await wrapper.setProps({ source: 'One\n\nTwo **more**' })
    await new Promise(resolve => setTimeout(resolve, 0))

    expect(prose(wrapper).html()).toContain('<strong>')
  })
})
