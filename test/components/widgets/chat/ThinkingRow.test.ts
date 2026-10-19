import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import WidgetsChatThinkingRow from '~/components/widgets/chat/ThinkingRow.vue'

const stubs = { UIcon: true }
const mount = (props: any, slots?: Record<string, string>) =>
  mountSuspended(WidgetsChatThinkingRow, { props, slots, global: { stubs } })

describe('WidgetsChatThinkingRow', () => {
  it('shows the latest line while streaming', async () => {
    const w = await mount({ event: { id: 'th', type: 'thinking', text: 'First thought.\nNeed the API shape.', done: false } })
    expect(w.text()).toContain('Thinking…')
    expect(w.find('.wc-think-latest').text()).toBe('Need the API shape.')
    expect(w.find('.wc-think-body').exists()).toBe(false)
  })

  it('puts the live status line where Thinking was, and keeps the latest line', async () => {
    const w = await mount(
      { event: { id: 'th', type: 'thinking', text: 'First thought.\nNeed the API shape.', done: false } },
      { status: '<div class="wc-status">Shaping…</div>' }
    )
    expect(w.find('.wc-think-status').text()).toContain('Shaping…')
    expect(w.find('.wc-bullet--think').exists()).toBe(false)
    expect(w.text()).not.toContain('Thinking…')
    expect(w.find('.wc-think-latest').text()).toBe('Need the API shape.')
    await w.find('.wc-think-preview').trigger('click')
    expect(w.find('.wc-think-body').text()).toBe('First thought.\nNeed the API shape.')
  })

  it('keeps Thought for once done, even if a status slot is handed in', async () => {
    const w = await mount(
      { event: { id: 'th', type: 'thinking', text: 'a\nb', done: true }, elapsedMs: 12_400 },
      { status: '<div class="wc-status">Shaping…</div>' }
    )
    expect(w.text()).toContain('Thought for 12s')
    expect(w.find('.wc-think-status').exists()).toBe(false)
  })

  it('says the block\'s own time over the turn\'s, and claims none when it has neither', async () => {
    const own = await mount({ event: { id: 'th', type: 'thinking', text: 'a', done: true, ms: 3_400 }, elapsedMs: 116_000 })
    expect(own.text()).toContain('Thought for 3s')
    const none = await mount({ event: { id: 'th2', type: 'thinking', text: 'a', done: true } })
    expect(none.text()).not.toMatch(/Thought for/)
    expect(none.text()).toContain('Thought')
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
