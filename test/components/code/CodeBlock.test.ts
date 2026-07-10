import { describe, it, expect, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import CodeBlock from '~/components/code/CodeBlock.vue'

// Shiki is heavy and async; stub the highlighter so the mount test stays fast
// and deterministic. We only assert CodeBlock wires the result into the DOM.
vi.mock('~/components/code/highlight.client', () => ({
  highlightCode: vi.fn(async (code: string) => `<span class="line">${code}</span>`)
}))

describe('CodeBlock', () => {
  it('renders the highlighted code returned by highlightCode', async () => {
    const wrapper = await mountSuspended(CodeBlock, { props: { code: 'const a = 1' } })
    expect(wrapper.find('pre.shiki').exists()).toBe(true)
    expect(wrapper.html()).toContain('const a = 1')
  })

  it('handles empty code without error', async () => {
    const wrapper = await mountSuspended(CodeBlock, { props: { code: '' } })
    expect(wrapper.find('pre').exists()).toBe(true)
  })
})
