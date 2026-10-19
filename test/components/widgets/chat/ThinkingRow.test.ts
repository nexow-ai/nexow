import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import WidgetsChatThinkingRow from '~/components/widgets/chat/ThinkingRow.vue'

const stubs = { UIcon: true }
const mount = (props: any) => mountSuspended(WidgetsChatThinkingRow, { props, global: { stubs } })

describe('WidgetsChatThinkingRow', () => {
  it('shows the latest line while streaming', async () => {
    const w = await mount({ event: { id: 'th', type: 'thinking', text: 'First thought.\nNeed the API shape.', done: false } })
    expect(w.text()).toContain('Thinking…')
    expect(w.find('.wc-think-latest').text()).toBe('Need the API shape.')
    expect(w.find('.wc-think-body').exists()).toBe(false)
  })

  it('says how long it thought once done, and expands to the full text', async () => {
    const w = await mount({ event: { id: 'th', type: 'thinking', text: 'a\nb', done: true }, elapsedMs: 12_400 })
    expect(w.text()).toContain('Thought for 12s')
    expect(w.find('.wc-think-latest').exists()).toBe(false)
    await w.find('.wc-row-head').trigger('click')
    expect(w.find('.wc-think-body').text()).toBe('a\nb')
    expect(w.find('.wc-row-head').attributes('aria-expanded')).toBe('true')
  })
})
