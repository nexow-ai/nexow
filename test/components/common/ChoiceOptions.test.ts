// Answer options used to be pills — the shape this app uses for STATUS — so the
// one control the conversation actually waits on looked like metadata. These
// assert what makes them read as choices: a real <button> per option, a pick
// marker, and a click that carries the option's text back. Once a pick is
// stored, the chosen row stays checked and further clicks are ignored.
import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import ChoiceOptions from '~/components/common/ChoiceOptions.vue'

const stubs = { UIcon: true }

describe('CommonChoiceOptions', () => {
  it('renders one button per option with a pick marker', async () => {
    const wrapper = await mountSuspended(ChoiceOptions, {
      props: { options: ['Line chart', 'Candlesticks'] },
      global: { stubs }
    })
    const buttons = wrapper.findAll('button.choice-option')
    expect(buttons).toHaveLength(2)
    expect(buttons[0]!.attributes('type')).toBe('button')
    expect(buttons[0]!.text()).toContain('Line chart')
    // The marker is what says "pick one" rather than "here is a tag".
    expect(wrapper.findAll('.choice-option-marker')).toHaveLength(2)
  })

  it('emits the option text on click', async () => {
    const wrapper = await mountSuspended(ChoiceOptions, {
      props: { options: ['Candlesticks'] },
      global: { stubs }
    })
    await wrapper.get('button.choice-option').trigger('click')
    expect(wrapper.emitted('select')?.[0]).toEqual(['Candlesticks'])
  })

  it('drops blank options and renders nothing when none are left', async () => {
    const wrapper = await mountSuspended(ChoiceOptions, {
      props: { options: ['   ', ''] },
      global: { stubs }
    })
    expect(wrapper.find('.choice-options').exists()).toBe(false)
  })

  it('disables every option while a turn is in flight', async () => {
    const wrapper = await mountSuspended(ChoiceOptions, {
      props: { options: ['A', 'B'], disabled: true },
      global: { stubs }
    })
    for (const b of wrapper.findAll('button.choice-option')) {
      expect(b.attributes('disabled')).toBeDefined()
    }
  })

  it('swaps the marker for an icon when one is given', async () => {
    const wrapper = await mountSuspended(ChoiceOptions, {
      props: { options: ['Start here'], icon: 'i-lucide-sparkles', variant: 'example' },
      global: { stubs }
    })
    expect(wrapper.find('.choice-option-marker').exists()).toBe(false)
    expect(wrapper.find('.choice-options--example').exists()).toBe(true)
  })

  it('marks the selected option and locks further picks', async () => {
    const wrapper = await mountSuspended(ChoiceOptions, {
      props: { options: ['Add legend', 'Add quake list'], selected: 'Add legend' },
      global: { stubs }
    })
    expect(wrapper.find('.choice-options--answered').exists()).toBe(true)
    const buttons = wrapper.findAll('button.choice-option')
    expect(buttons[0]!.classes()).toContain('choice-option--selected')
    expect(buttons[0]!.attributes('aria-pressed')).toBe('true')
    expect(buttons[1]!.attributes('aria-pressed')).toBe('false')
    for (const b of buttons) expect(b.attributes('disabled')).toBeDefined()
    await buttons[1]!.trigger('click')
    expect(wrapper.emitted('select')).toBeUndefined()
  })
})
