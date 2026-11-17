// The standard tab row every side panel renders under its title bar. It promises
// three things: the row sits inside the sub-header (so the tab shape has a rule to
// stand on), selection round-trips through v-model, and `fill` defaults to ON so
// panel tabs stretch instead of huddling at the left edge.
//
// UiSegmentedControl in fill mode also renders a HIDDEN aria-hidden mirror row of
// the same buttons to measure natural label widths, so every query here goes
// through aria-label (which only the real buttons carry) rather than text.

import { describe, it, expect } from 'vitest'
import { h } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import PanelTabs from '~/components/ui/PanelTabs.vue'

const items = [
  { value: null, label: 'All', icon: 'i-lucide-list' },
  { value: 'installed', label: 'Installed', icon: 'i-lucide-box' },
  { value: 'drafts', label: 'Drafts', icon: 'i-lucide-file-pen', chip: { show: true, color: 'error' as const } }
]

/** Real tabs only — the fit-measuring mirror row is aria-hidden and label-less. */
function tabs(html: string): string[] {
  return [...html.matchAll(/aria-label="([^"]+)"/g)].map(m => m[1]!)
}

describe('PanelTabs', () => {
  it('renders the row inside the panel sub-header', async () => {
    const wrapper = await mountSuspended(PanelTabs, {
      props: { modelValue: null, items }
    })
    expect(wrapper.find('.chrome-panel-subheader').exists()).toBe(true)
    // …and the tab strip is inside it, not a sibling of it.
    const strip = wrapper.find('.chrome-panel-subheader > div')
    expect(strip.exists()).toBe(true)
    expect(strip.find('button').exists()).toBe(true)
  })

  it('renders one labelled tab per item', async () => {
    const wrapper = await mountSuspended(PanelTabs, {
      props: { modelValue: null, items }
    })
    expect(tabs(wrapper.html())).toEqual(['All', 'Installed', 'Drafts'])
  })

  it('emits the clicked tab value, including the null "all" tab', async () => {
    const wrapper = await mountSuspended(PanelTabs, {
      props: { modelValue: 'installed', items }
    })
    await wrapper.find('button[aria-label="Drafts"]').trigger('click')
    expect(wrapper.emitted('update:modelValue')?.[0]).toEqual(['drafts'])

    await wrapper.find('button[aria-label="All"]').trigger('click')
    expect(wrapper.emitted('update:modelValue')?.[1]).toEqual([null])
  })

  it('marks the selected tab — and only that one — as the active tab shape', async () => {
    const wrapper = await mountSuspended(PanelTabs, {
      props: { modelValue: 'installed', items }
    })
    expect(wrapper.findAll('.chrome-tab-sub--active')).toHaveLength(1)
    const active = wrapper.find('.chrome-tab-sub--active')
    expect(active.attributes('aria-label')).toBe('Installed')
  })

  it('moves the active shape when the model changes, without rebuilding the row', async () => {
    const wrapper = await mountSuspended(PanelTabs, {
      props: { modelValue: 'installed', items }
    })
    await wrapper.setProps({ modelValue: 'drafts' })
    expect(wrapper.find('.chrome-tab-sub--active').attributes('aria-label')).toBe('Drafts')
    expect(tabs(wrapper.html())).toEqual(['All', 'Installed', 'Drafts'])
  })

  it('is compact by default (like the header screen tabs) and stretches when fill is on', async () => {
    const natural = await mountSuspended(PanelTabs, {
      props: { modelValue: null, items }
    })
    // The fit-measuring mirror row only exists in fill mode.
    expect(natural.find('.invisible.absolute').exists()).toBe(false)
    expect(natural.find('.chrome-tab-sub-shell').classes()).toContain('shrink')
    expect(tabs(natural.html())).toEqual(['All', 'Installed', 'Drafts'])

    const filled = await mountSuspended(PanelTabs, {
      props: { modelValue: null, items, fill: true }
    })
    expect(filled.find('.invisible.absolute').exists()).toBe(true)
    expect(filled.find('.chrome-panel-subheader > div > div').classes()).toContain('w-full')
  })

  // Push mode rules the panels' title bars with the chrome accent and hangs a flush
  // row's tabs from that line. A row with something between it and the title bar has
  // no line overhead, so it must say so and keep the rule it stands on.
  it('marks itself flush under the title bar, unless told it is not', async () => {
    const flush = await mountSuspended(PanelTabs, { props: { modelValue: null, items } })
    expect(flush.find('.chrome-panel-subheader').classes()).toContain('chrome-panel-subheader--flush')

    const below = await mountSuspended(PanelTabs, { props: { modelValue: null, items, flush: false } })
    expect(below.find('.chrome-panel-subheader').classes()).not.toContain('chrome-panel-subheader--flush')
  })

  it('renders trailing content beside the tabs', async () => {
    const wrapper = await mountSuspended(PanelTabs, {
      props: { modelValue: null, items },
      slots: { trailing: () => h('button', { class: 'trailing-action' }, 'New') }
    })
    const trailing = wrapper.find('.trailing-action')
    expect(trailing.exists()).toBe(true)
    // Last child of the row: after the tab strip, not inside it.
    expect(trailing.element.parentElement).toBe(wrapper.find('.chrome-panel-subheader > div').element)
  })
})
