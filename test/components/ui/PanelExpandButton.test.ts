// The maximize / restore control every panel title bar carries, left of its close
// button. Its whole job is to drive the ONE shared expand slot (usePanelExpand):
// two panels can never be maximized at once, and the icon + label have to follow
// that state, since the same button is what brings the panel back.

import { describe, it, expect, beforeEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import PanelExpandButton from '~/components/ui/PanelExpandButton.vue'
import { usePanelExpand } from '~/composables/ui-chrome/usePanelExpand'

const mount = (panelId: string) => mountSuspended(PanelExpandButton, { props: { panelId } })

describe('PanelExpandButton', () => {
  beforeEach(() => { usePanelExpand().collapsePanel() })

  it('expands its own panel and restores it on a second click', async () => {
    const { expandedPanelId } = usePanelExpand()
    const wrapper = await mount('library')

    await wrapper.find('button').trigger('click')
    expect(expandedPanelId.value).toBe('library')

    await wrapper.find('button').trigger('click')
    expect(expandedPanelId.value).toBe(null)
  })

  it('reads as expand while collapsed and as restore while expanded', async () => {
    const wrapper = await mount('library')
    expect(wrapper.find('button').attributes('aria-label')).toBe('Expand panel')

    await wrapper.find('button').trigger('click')
    expect(wrapper.find('button').attributes('aria-label')).toBe('Restore panel')
  })

  // One slot, not one per panel: maximizing a second panel has to take the sheet
  // over rather than leave two of them stacked on the same backdrop.
  it('follows only its own panel id', async () => {
    const wrapper = await mount('settings')
    usePanelExpand().togglePanelExpanded('library')
    await nextTick()
    expect(wrapper.find('button').attributes('aria-label')).toBe('Expand panel')

    await wrapper.find('button').trigger('click')
    expect(usePanelExpand().expandedPanelId.value).toBe('settings')
  })
})
