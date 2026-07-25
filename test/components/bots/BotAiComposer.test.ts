import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import BotAiComposer from '~/components/bots/BotAiComposer.vue'

describe('BotAiComposer', () => {
  it('renders the hero pitch, rotating examples, and generate CTA', async () => {
    const wrapper = await mountSuspended(BotAiComposer, {
      props: { modelValue: '', hero: true }
    })

    expect(wrapper.text()).toContain('Describe it with AI')
    expect(wrapper.text()).toContain('Generate bot')
    expect(wrapper.text()).toContain('tell me when BTC drops 5% in an hour')
    expect(wrapper.find('textarea').exists()).toBe(true)
  })

  it('emits submit with the draft when Generate is clicked', async () => {
    const wrapper = await mountSuspended(BotAiComposer, {
      props: { modelValue: 'alert me on BTC dumps', hero: true }
    })

    const btn = wrapper.findAll('button').find((b) => b.text().includes('Generate bot'))
    expect(btn).toBeTruthy()
    await btn!.trigger('click')
    expect(wrapper.emitted('submit')?.[0]).toEqual(['alert me on BTC dumps'])
  })

  it('fills the draft when an example chip is clicked', async () => {
    const wrapper = await mountSuspended(BotAiComposer, {
      props: { modelValue: '', hero: true }
    })

    const chip = wrapper.findAll('button').find((b) => b.text().includes('BTC drops'))
    expect(chip).toBeTruthy()
    await chip!.trigger('click')
    expect(wrapper.emitted('update:modelValue')?.[0]?.[0]).toContain('BTC')
  })
})
