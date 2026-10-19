import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { nextTick } from 'vue'
import WidgetsChatComposer from '~/components/widgets/chat/Composer.vue'

const IDEAS = ['Snake game with a neon CRT look', 'Live ISS position on a world map']

async function mount(over: Record<string, unknown> = {}) {
  const wrapper = await mountSuspended(WidgetsChatComposer, {
    props: {
      mode: 'build' as const,
      queue: [],
      filePaths: [],
      venues: [],
      placeholders: IDEAS,
      webSearch: false,
      reasoningOn: false,
      turbo: false,
      pinnedVenues: [],
      staged: [],
      contextTokens: 0,
      contextLimit: 100,
      contextRatio: 0,
      draft: '',
      'onUpdate:draft': (v: string) => wrapper.setProps({ draft: v }),
      ...over
    }
  })
  return wrapper
}

describe('WidgetsChatComposer suggestions', () => {
  it('paints the rotating idea as an overlay with a Tab key chip', async () => {
    const wrapper = await mount()
    const overlay = wrapper.find('.wc-suggest')
    expect(overlay.exists()).toBe(true)
    expect(overlay.text()).toContain(IDEAS[0])
    expect(overlay.find('kbd').text()).toBe('Tab')
    // The native placeholder stays empty so the two never double up.
    expect(wrapper.find('textarea').attributes('placeholder')).toBe('')
  })

  it('Tab copies the visible idea into the draft and advances to the next one', async () => {
    const wrapper = await mount()
    await wrapper.find('textarea').trigger('keydown', { key: 'Tab' })
    await nextTick()
    expect(wrapper.props('draft')).toBe(IDEAS[0])
    expect(wrapper.find('.wc-suggest').exists()).toBe(false)

    await wrapper.setProps({ draft: '' })
    await nextTick()
    expect(wrapper.find('.wc-suggest').text()).toContain(IDEAS[1])
  })

  it('Tab leaves a non-empty draft alone and Shift+Tab still flips plan mode', async () => {
    const wrapper = await mount({ draft: 'hello' })
    expect(wrapper.find('.wc-suggest').exists()).toBe(false)
    await wrapper.find('textarea').trigger('keydown', { key: 'Tab' })
    expect(wrapper.props('draft')).toBe('hello')

    await wrapper.find('textarea').trigger('keydown', { key: 'Tab', shiftKey: true })
    expect(wrapper.emitted('update:mode')?.[0]).toEqual(['plan'])
    expect(wrapper.props('draft')).toBe('hello')
  })

  it('hides the idea while a turn runs or the composer is gated', async () => {
    const busy = await mount({ busy: true })
    expect(busy.find('.wc-suggest').exists()).toBe(false)
    expect(busy.find('textarea').attributes('placeholder')).not.toBe('')

    const gated = await mount({ disabled: true })
    expect(gated.find('.wc-suggest').exists()).toBe(false)
  })
})
