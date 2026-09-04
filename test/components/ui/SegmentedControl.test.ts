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

  it('keeps the selected fill-tab label when others fall back to icons', async () => {
    const fillItems = [
      { value: 'a', label: 'Alpha', icon: 'i-lucide-a' },
      { value: 'b', label: 'Beta', icon: 'i-lucide-b' }
    ]
    const wrapper = await mountSuspended(SegmentedControl, {
      props: { modelValue: 'a', items: fillItems, fill: true },
      attachTo: document.body
    })
    const root = wrapper.find('.w-full').element as HTMLElement
    Object.defineProperty(root, 'clientWidth', { configurable: true, value: 120 })
    for (const mirrored of root.querySelectorAll('[aria-hidden="true"] button')) {
      Object.defineProperty(mirrored, 'getBoundingClientRect', {
        configurable: true,
        value: () => ({ width: 90, height: 24, top: 0, left: 0, right: 90, bottom: 24, x: 0, y: 0, toJSON: () => {} })
      })
    }
    await wrapper.setProps({ items: [...fillItems] })
    await wrapper.vm.$nextTick()

    const buttons = wrapper.findAll('button').filter(
      b => !b.element.closest('[aria-hidden="true"]')
    )
    expect(buttons).toHaveLength(fillItems.length)
    // Selected tab keeps its readable name; the rest stay icon-only.
    expect(buttons[0]!.text()).toContain('Alpha')
    expect(buttons[1]!.text()).not.toContain('Beta')
    expect(buttons[1]!.attributes('aria-label')).toBe('Beta')
    wrapper.unmount()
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

// A profile carries a dozen tabs and a side panel can be dragged down to 240px.
// Dividing the row equally there leaves ~18px per tab — icons colliding, nothing
// tappable — so past a floor the row stops sharing its width and scrolls instead.
describe('SegmentedControl — more tabs than the row can hold', () => {
  const manyTabs = Array.from({ length: 12 }, (_, i) => ({
    value: `t${i}`,
    label: `Tab ${i}`,
    icon: 'i-lucide-box'
  }))

  /** Mount at a pinned row width, with labels too wide to fit their slot. */
  async function mountAt(width: number) {
    const wrapper = await mountSuspended(SegmentedControl, {
      props: { modelValue: 't0', items: manyTabs, fill: true },
      attachTo: document.body
    })
    const root = wrapper.find('.w-full').element as HTMLElement
    Object.defineProperty(root, 'clientWidth', { configurable: true, value: width })
    for (const mirrored of root.querySelectorAll('[aria-hidden="true"] button')) {
      Object.defineProperty(mirrored, 'getBoundingClientRect', {
        configurable: true,
        value: () => ({ width: 90, height: 24, top: 0, left: 0, right: 90, bottom: 24, x: 0, y: 0, toJSON: () => {} })
      })
    }
    // Re-run the measurement now that the row has a size: one tick for the
    // measurement, one more for the layout it decides on.
    await wrapper.setProps({ items: [...manyTabs] })
    await new Promise((resolve) => setTimeout(resolve, 0))
    await wrapper.vm.$nextTick()
    // An unselected tab's slot — the selected one keeps its label and claims
    // natural width, so the rail/equal-share rules live on the others. The slot
    // is the flex child wrapper around the tooltip, not the tooltip root.
    const btn = wrapper.find('button[aria-label="Tab 1"]').element as HTMLElement
    const slot = btn.closest('.min-w-8, .flex-1') as HTMLElement
    return { wrapper, root, slot }
  }

  it('scrolls, keeping every tab at a tap target, in a 260px row', async () => {
    const { wrapper, root, slot } = await mountAt(260)

    // Tight rail: each icon keeps a tap target and the row scrolls instead of
    // crushing tabs. min-w-8 / snap mark the tight layout (rail-x is always on
    // for fill rows so the scrollbar gutter cannot un-centre a pill track).
    expect(slot.className).toContain('min-w-8')
    expect(slot.className).toContain('snap-start')
    expect(slot.className).not.toContain('flex-1')
    // All twelve stay reachable — the row scrolls, it does not drop any.
    const visible = wrapper.findAll('button[aria-label^="Tab "]')
      .filter(b => !b.element.closest('[aria-hidden="true"]'))
    expect(visible).toHaveLength(manyTabs.length)
    // Selected tab still spells its name out while the rest are icon-only.
    expect(visible[0]!.text()).toContain('Tab 0')
    expect(visible[1]!.text()).not.toContain('Tab 1')
    wrapper.unmount()
  })

  it('goes back to sharing the width once the row is wide enough', async () => {
    const { wrapper, slot } = await mountAt(900)

    expect(slot.className).toContain('flex-1')
    expect(slot.className).not.toContain('min-w-8')
    wrapper.unmount()
  })

  it('reserves the selected label before deciding the row is tight', async () => {
    // Seven theme-domain tabs in a mid-width panel: equal slots look fine
    // (~34px), but once the selected tab keeps its label the leftover icon
    // budget drops under the tap floor — must scroll, not overflow/clip.
    const domainTabs = [
      { value: 'general', label: 'General', icon: 'i-lucide-sliders-horizontal' },
      { value: 'canvas', label: 'Canvas', icon: 'i-lucide-layout-dashboard' },
      { value: 'widgets', label: 'Widgets', icon: 'i-lucide-box' },
      { value: 'panels', label: 'Panels', icon: 'i-lucide-panel-right' },
      { value: 'loader', label: 'Loader', icon: 'i-lucide-loader-circle' },
      { value: 'modal', label: 'Modal', icon: 'i-lucide-app-window' },
      { value: 'profile', label: 'Profile', icon: 'i-lucide-user-round' }
    ]
    const wrapper = await mountSuspended(SegmentedControl, {
      props: { modelValue: 'general', items: domainTabs, fill: true },
      attachTo: document.body
    })
    const root = wrapper.find('.w-full').element as HTMLElement
    Object.defineProperty(root, 'clientWidth', { configurable: true, value: 280 })
    for (const mirrored of root.querySelectorAll('[aria-hidden="true"] button')) {
      Object.defineProperty(mirrored, 'getBoundingClientRect', {
        configurable: true,
        value: () => ({ width: 88, height: 24, top: 0, left: 0, right: 88, bottom: 24, x: 0, y: 0, toJSON: () => {} })
      })
    }
    await wrapper.setProps({ items: [...domainTabs] })
    await new Promise(resolve => setTimeout(resolve, 0))
    await wrapper.vm.$nextTick()

    const btn = wrapper.find('button[aria-label="Canvas"]').element as HTMLElement
    const slot = btn.closest('.min-w-8, .flex-1') as HTMLElement
    expect(slot.className).toContain('min-w-8')
    const visible = wrapper.findAll('button')
      .filter(b => !b.element.closest('[aria-hidden="true"]'))
    expect(visible[0]!.text()).toContain('General')
    expect(visible[1]!.attributes('aria-label')).toBe('Canvas')
    expect(visible[1]!.text()).not.toContain('Canvas')
    wrapper.unmount()
  })
})
