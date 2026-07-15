import { describe, it, expect, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'

vi.mock('~/components/code/highlight.client', () => ({
  highlightCodeHtml: vi.fn(async (code: string) =>
    `<pre class="shiki shiki-themes material-theme-lighter material-theme material-theme-palenight"><code><span class="line">${code}</span></code></pre>`
  ),
  highlightCode: vi.fn(async (code: string) => `<span class="line">${code}</span>`)
}))

const { default: CodeBlock } = await import('~/components/code/CodeBlock.vue')

describe('CodeBlock', () => {
  it('renders Shiki-highlighted markup', async () => {
    const wrapper = await mountSuspended(CodeBlock, { props: { code: 'const a = 1' } })
    expect(wrapper.find('.shiki').exists()).toBe(true)
    expect(wrapper.html()).toContain('const a = 1')
  })

  it('handles empty code without error', async () => {
    const wrapper = await mountSuspended(CodeBlock, { props: { code: '' } })
    expect(wrapper.find('.code-block').exists()).toBe(true)
  })
})
