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

  it('rounds every chip when pill is set', async () => {
    const wrapper = await mountSuspended(SegmentedControl, {
      props: { modelValue: null, items, pill: true }
    })
    const buttons = wrapper.findAll('button').filter(
      b => !b.element.closest('[aria-hidden="true"]')
    )
    expect(buttons.length).toBeGreaterThan(0)
    for (const button of buttons) {
      expect(button.classes()).toContain('rounded-full')
    }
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

  it('shows fill tab labels when the row is wide enough', async () => {
    const fillItems = [
      { value: 'a', label: 'Alpha', icon: 'i-lucide-a' },
      { value: 'b', label: 'Beta', icon: 'i-lucide-b' }
    ]
    const { wrapper } = await mountAt(fillItems, 'a', 400, 80)
    expect(rowLabels(wrapper)).toEqual(['Alpha', 'Beta'])
    expect(wrapper.find('[data-seg-more]').exists()).toBe(false)
    wrapper.unmount()
  })
})

/** Mount a fill row at a pinned width, every tab (and the More button) measuring
 *  `labelWidth` in the mirror. */
async function mountAt(
  items: { value: string, label: string, icon: string, chip?: { show: boolean } }[],
  modelValue: string,
  width: number,
  labelWidth: number,
  variant: 'segmented' | 'tabs' = 'segmented'
) {
  const wrapper = await mountSuspended(SegmentedControl, {
    props: { modelValue, items, fill: true, variant },
    attachTo: document.body
  })
  const root = wrapper.find('.w-full').element as HTMLElement
  Object.defineProperty(root, 'clientWidth', { configurable: true, value: width })
  for (const mirrored of root.querySelectorAll('[aria-hidden="true"] button')) {
    Object.defineProperty(mirrored, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({ width: labelWidth, height: 24, top: 0, left: 0, right: labelWidth, bottom: 24, x: 0, y: 0, toJSON: () => {} })
    })
  }
  // Re-run the measurement now that the row has a size: one tick for the
  // measurement, one more for the layout it decides on.
  await wrapper.setProps({ items: [...items] })
  await new Promise(resolve => setTimeout(resolve, 0))
  await wrapper.vm.$nextTick()
  return { wrapper, root }
}

type Mounted = Awaited<ReturnType<typeof mountAt>>['wrapper']

/** The tabs drawn in the row (not the mirror, not the More button), by name. */
function rowLabels(wrapper: Mounted): string[] {
  return wrapper.findAll('[data-seg-item]').map(b => b.attributes('aria-label') ?? '')
}

// A tab is never a bare icon. A profile carries a dozen tabs and a side panel can be
// dragged down to 240px: the tabs that do not fit move into a labelled More menu.
describe('SegmentedControl — more tabs than the row can hold', () => {
  const manyTabs = Array.from({ length: 12 }, (_, i) => ({
    value: `t${i}`,
    label: `Tab ${i}`,
    icon: 'i-lucide-box'
  }))

  it('keeps the tabs that fit, by name, and moves the rest into More', async () => {
    // 290px, 90px a tab, 4px gaps: two tabs + More.
    const { wrapper } = await mountAt(manyTabs, 't0', 290, 90)

    expect(rowLabels(wrapper)).toEqual(['Tab 0', 'Tab 1'])
    // Every tab in the row spells its name out.
    for (const button of wrapper.findAll('[data-seg-item]')) {
      expect(button.text()).toContain(button.attributes('aria-label'))
    }
    expect(wrapper.find('[data-seg-more]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('keeps the selected tab in the row wherever it sits in the list', async () => {
    const { wrapper } = await mountAt(manyTabs, 't9', 290, 90)

    expect(rowLabels(wrapper)).toEqual(['Tab 0', 'Tab 9'])
    expect(wrapper.find('button[aria-label="Tab 9"]').text()).toContain('Tab 9')
    wrapper.unmount()
  })

  it('goes back to sharing the width once the row is wide enough', async () => {
    const { wrapper } = await mountAt(manyTabs, 't0', 1200, 90)

    expect(rowLabels(wrapper)).toHaveLength(manyTabs.length)
    expect(wrapper.find('[data-seg-more]').exists()).toBe(false)
    const slot = wrapper.find('button[aria-label="Tab 1"]').element as HTMLElement
    expect(slot.className).toContain('flex-1')
    wrapper.unmount()
  })

  it('never leaves the row empty, however narrow', async () => {
    const { wrapper } = await mountAt(manyTabs, 't4', 60, 90)

    expect(rowLabels(wrapper)).toEqual(['Tab 4'])
    wrapper.unmount()
  })
})

describe('SegmentedControl — tabs are a keyboard tablist', () => {
  const tabItems = [
    { value: 'a', label: 'Alpha', icon: 'i-lucide-a' },
    { value: 'b', label: 'Beta', icon: 'i-lucide-b' },
    { value: 'c', label: 'Gamma', icon: 'i-lucide-c' }
  ]

  it('exposes tablist / tab roles with one tab stop', async () => {
    const { wrapper } = await mountAt(tabItems, 'b', 600, 80, 'tabs')

    expect(wrapper.find('[role="tablist"]').exists()).toBe(true)
    const tabs = wrapper.findAll('[role="tab"]')
    expect(tabs).toHaveLength(3)
    expect(tabs.map(tab => tab.attributes('aria-selected'))).toEqual(['false', 'true', 'false'])
    expect(tabs.map(tab => tab.attributes('tabindex'))).toEqual(['-1', '0', '-1'])
    wrapper.unmount()
  })

  it('moves the selection with the arrow keys, Home and End', async () => {
    const { wrapper } = await mountAt(tabItems, 'b', 600, 80, 'tabs')
    const list = wrapper.find('[role="tablist"]')
    ;(wrapper.find('button[aria-label="Beta"]').element as HTMLElement).focus()

    await list.trigger('keydown', { key: 'ArrowRight' })
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual(['c'])
    await list.trigger('keydown', { key: 'Home' })
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual(['a'])
    await list.trigger('keydown', { key: 'End' })
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual(['c'])
    wrapper.unmount()
  })
})
