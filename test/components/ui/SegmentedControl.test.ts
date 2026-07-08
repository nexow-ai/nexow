import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import SegmentedControl from '~/components/ui/SegmentedControl.vue'

// A representative item set mirroring the log-filter usage: the first item has
// a `null` value (the "All" option) to prove null is a real, selectable value.
const items = [
  { value: null, label: 'All', color: 'primary' },
  { value: 'error', label: 'Errors', color: 'error' },
  { value: 'warn', label: 'Warnings', color: 'warning' }
]

describe('SegmentedControl', () => {
  it('renders one button per item with their labels', async () => {
    const wrapper = await mountSuspended(SegmentedControl, {
      props: { modelValue: null, items }
    })
    const buttons = wrapper.findAll('button')
    expect(buttons).toHaveLength(items.length)
    expect(wrapper.text()).toContain('All')
    expect(wrapper.text()).toContain('Errors')
    expect(wrapper.text()).toContain('Warnings')
  })

  it('emits update:modelValue with the clicked item value', async () => {
    const wrapper = await mountSuspended(SegmentedControl, {
      props: { modelValue: null, items }
    })
    const buttons = wrapper.findAll('button')
    // Click "Errors" (index 1).
    await buttons[1]!.trigger('click')
    expect(wrapper.emitted('update:modelValue')?.[0]).toEqual(['error'])
  })

  it('emits a null value when the null item is clicked', async () => {
    // Start with a non-null selection so clicking "All" (null) is meaningful.
    const wrapper = await mountSuspended(SegmentedControl, {
      props: { modelValue: 'error', items }
    })
    const buttons = wrapper.findAll('button')
    // Click "All" (index 0) whose value is null.
    await buttons[0]!.trigger('click')
    expect(wrapper.emitted('update:modelValue')?.[0]).toEqual([null])
  })

  it('keeps a stable structure regardless of which item is selected', async () => {
    // The selected item is styled differently (soft + its color) but the number
    // of rendered buttons must not change with the selection. Asserting button
    // count stays constant across selections is a robust structural check.
    const a = await mountSuspended(SegmentedControl, {
      props: { modelValue: null, items }
    })
    const b = await mountSuspended(SegmentedControl, {
      props: { modelValue: 'warn', items }
    })
    expect(a.findAll('button')).toHaveLength(items.length)
    expect(b.findAll('button')).toHaveLength(items.length)
  })

  it('renders icon-only fill tabs with aria-labels and equal flex sizing', async () => {
    const fillItems = [
      { value: 'a', label: 'Alpha', icon: 'i-lucide-a' },
      { value: 'b', label: 'Beta', icon: 'i-lucide-b' }
    ]
    const wrapper = await mountSuspended(SegmentedControl, {
      props: { modelValue: 'a', items: fillItems, fill: true }
    })
    const buttons = wrapper.findAll('button')
    expect(buttons).toHaveLength(fillItems.length)
    expect(buttons[0]!.attributes('aria-label')).toBe('Alpha')
    expect(buttons[1]!.attributes('aria-label')).toBe('Beta')
    expect(wrapper.find('.w-full').exists()).toBe(true)
  })
})
