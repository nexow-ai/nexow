// A maximized panel's title lists the other panels; picking one opens it maximized.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { h } from 'vue'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import PanelSwitcher from '~/components/ui/PanelSwitcher.vue'

const { state } = vi.hoisted(() => ({
  state: { expanded: 'library' as string | null, expandPanel: vi.fn(), communityOpen: false, toggle: vi.fn() }
}))
mockNuxtImport('usePanelExpand', () => () => ({
  isPanelExpanded: (id: string) => state.expanded === id,
  expandPanel: state.expandPanel
}))
mockNuxtImport('usePanelButtons', () => () => ({
  panels: ref([
    { id: 'library', label: 'Widgets', icon: 'i-lucide-box', kbds: [], isOpen: () => true, toggle: vi.fn() },
    { id: 'community', label: 'Community', icon: 'i-lucide-users', kbds: [], isOpen: () => state.communityOpen, toggle: state.toggle }
  ])
}))

const mount = (panelId = 'library') => mountSuspended(PanelSwitcher, { props: { panelId }, slots: { default: () => h('span', 'Widgets') } })

describe('UiPanelSwitcher', () => {
  beforeEach(() => { state.expanded = 'library'; state.expandPanel.mockClear(); state.toggle.mockClear() })

  it('is a plain title while the panel is docked', async () => {
    state.expanded = null
    const wrapper = await mount()
    expect(wrapper.find('[data-testid="panel-switcher"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('Widgets')
  })

  it('opens another panel maximized in place of this one', async () => {
    const wrapper = await mount()
    const items = (wrapper.findComponent({ name: 'UDropdownMenu' }).props('items') as Array<Array<{ label: string; onSelect: () => void }>>).flat()
    items.find((i) => i.label === 'Community')!.onSelect()
    expect(state.toggle).toHaveBeenCalled()
    expect(state.expandPanel).toHaveBeenCalledWith('community')
  })
})
