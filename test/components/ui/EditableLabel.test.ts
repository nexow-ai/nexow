import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import EditableLabel from '~/components/ui/EditableLabel.vue'

describe('EditableLabel', () => {
  it('renders the text as a span when not editing', async () => {
    const wrapper = await mountSuspended(EditableLabel, {
      props: { modelValue: 'Hello' }
    })
    expect(wrapper.find('span').exists()).toBe(true)
    expect(wrapper.find('input').exists()).toBe(false)
    expect(wrapper.text()).toContain('Hello')
  })

  it('double-click shows an input; typing + Enter emits the trimmed value', async () => {
    const wrapper = await mountSuspended(EditableLabel, {
      props: { modelValue: 'Hello' }
    })
    await wrapper.find('span').trigger('dblclick')

    const input = wrapper.find('input')
    expect(input.exists()).toBe(true)

    // Whitespace around the new value should be trimmed on commit.
    await input.setValue('  World  ')
    await input.trigger('keydown.enter')

    expect(wrapper.emitted('update:modelValue')).toEqual([['World']])
  })

  it('Escape cancels without emitting and restores the span', async () => {
    const wrapper = await mountSuspended(EditableLabel, {
      props: { modelValue: 'Hello' }
    })
    await wrapper.find('span').trigger('dblclick')

    const input = wrapper.find('input')
    await input.setValue('Changed')
    await input.trigger('keydown.esc')

    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    // Back to display mode showing the original value.
    expect(wrapper.find('input').exists()).toBe(false)
    expect(wrapper.find('span').exists()).toBe(true)
    expect(wrapper.text()).toContain('Hello')
  })

  it('does not enter edit mode on dblclick when editable=false', async () => {
    const wrapper = await mountSuspended(EditableLabel, {
      props: { modelValue: 'Hello', editable: false }
    })
    await wrapper.find('span').trigger('dblclick')

    expect(wrapper.find('input').exists()).toBe(false)
    expect(wrapper.find('span').exists()).toBe(true)
  })
})
