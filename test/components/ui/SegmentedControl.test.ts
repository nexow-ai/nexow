import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import SegmentedControl from '~/components/ui/SegmentedControl.vue'

// A representative item set mirroring the log-filter usage: the first item has
// a `null` value (the "All" option) to prove null is a real, selectable value.
//
// `as const` on the colours is load-bearing: SegmentedItem types `color` as
// ButtonProps['color'], a union of literals, and without it these widen to `string`
// and the whole array stops matching the prop.
const items = [
  { value: null, label: 'All', color: 'primary' as const },
  { value: 'error', label: 'Errors', color: 'error' as const },
  { value: 'warn', label: 'Warnings', color: 'warning' as const }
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

  it('renders icon-only fill tabs with aria-labels when labels do not fit', async () => {
    const fillItems = [
      { value: 'a', label: 'Alpha', icon: 'i-lucide-a' },
      { value: 'b', label: 'Beta', icon: 'i-lucide-b' }
    ]
    const wrapper = await mountSuspended(SegmentedControl, {
      props: { modelValue: 'a', items: fillItems, fill: true }
    })
    const root = wrapper.find('.w-full')
    const buttons = root.findAll('button').filter(
      b => !b.element.closest('[aria-hidden="true"]')
    )
    expect(buttons).toHaveLength(fillItems.length)
    expect(buttons[0]!.attributes('aria-label')).toBe('Alpha')
    expect(buttons[1]!.attributes('aria-label')).toBe('Beta')
    expect(wrapper.find('.w-full').exists()).toBe(true)
  })

  it('shows fill tab labels without tooltips when the row is wide enough', async () => {
    const fillItems = [
      { value: 'a', label: 'Alpha', icon: 'i-lucide-a' },
      { value: 'b', label: 'Beta', icon: 'i-lucide-b' }
    ]
    const wrapper = await mountSuspended(SegmentedControl, {
      props: { modelValue: 'a', items: fillItems, fill: true },
      attachTo: document.body
    })
    const root = wrapper.find('.w-full').element as HTMLElement
    Object.defineProperty(root, 'clientWidth', { configurable: true, value: 400 })
    const mirror = root.querySelector('[aria-hidden="true"]') as HTMLElement
    for (const child of Array.from(mirror.children) as HTMLElement[]) {
      Object.defineProperty(child, 'getBoundingClientRect', {
        configurable: true,
        value: () => ({ width: 80, height: 24, top: 0, left: 0, right: 80, bottom: 24, x: 0, y: 0, toJSON: () => {} })
      })
    }
    await wrapper.setProps({ items: [...fillItems] })
    await wrapper.vm.$nextTick()

    expect(wrapper.text()).toContain('Alpha')
    expect(wrapper.text()).toContain('Beta')
    expect(wrapper.findAll('button[aria-label="Alpha"]')).toHaveLength(1)
    wrapper.unmount()
  })
})
