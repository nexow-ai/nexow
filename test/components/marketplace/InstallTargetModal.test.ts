// Install — which screen (the store's rule: Install is the only action that puts a
// widget on a screen, and it names the screen).
//
// What is protected: the screen in front of the reader is preselected; every screen
// that accepts widgets is offered under its workspace, the reader's workspace first;
// locked screens are not offered; confirming answers the chosen screen; with nowhere
// to put it, it says so and confirms nothing.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import InstallTargetModal from '~/components/marketplace/InstallTargetModal.vue'

const state = vi.hoisted(() => ({
  workspaces: [] as { id: string; name: string; dashboards: { id: string; name: string; locked?: boolean }[] }[],
  activeWorkspaceId: '',
  activeId: ''
}))

mockNuxtImport('useDashboards', () => () => ({
  workspaces: computed(() => state.workspaces),
  activeWorkspaceId: computed(() => state.activeWorkspaceId),
  activeId: computed(() => state.activeId)
}))

const ModalStub = { props: ['open', 'title'], template: '<div v-if="open" :data-title="title"><slot name="body" /><slot name="footer" /></div>' }

async function mount() {
  return await mountSuspended(InstallTargetModal, {
    props: { open: true, title: 'Snake' },
    global: { stubs: { UiModal: ModalStub } }
  })
}

describe('MarketplaceInstallTargetModal', () => {
  beforeEach(() => {
    state.workspaces = [
      { id: 'ws-other', name: 'Trading', dashboards: [{ id: 's-3', name: 'Desk' }, { id: 's-4', name: 'Frozen', locked: true }] },
      { id: 'ws-home', name: 'Home', dashboards: [{ id: 's-1', name: 'Main' }, { id: 's-2', name: 'Charts' }] }
    ]
    state.activeWorkspaceId = 'ws-home'
    state.activeId = 's-2'
  })

  it('preselects the screen in front of the reader and confirms it', async () => {
    const wrapper = await mount()
    expect(wrapper.find('[data-screen="s-2"]').attributes('aria-checked')).toBe('true')
    const confirm = wrapper.find('[data-action="confirm-install"]')
    expect(confirm.text()).toContain('Install on Charts')
    await confirm.trigger('click')
    expect(wrapper.emitted('confirm')).toEqual([['s-2']])
  })

  it('offers every open screen, the reader’s workspace first, and no locked one', async () => {
    const wrapper = await mount()
    expect(wrapper.findAll('[data-screen]').map((b) => b.attributes('data-screen'))).toEqual(['s-1', 's-2', 's-3'])
    expect(wrapper.text()).not.toContain('Frozen')
  })

  it('installs on another screen when one is picked', async () => {
    const wrapper = await mount()
    await wrapper.find('[data-screen="s-3"]').trigger('click')
    expect(wrapper.find('[data-screen="s-3"]').attributes('aria-checked')).toBe('true')
    await wrapper.find('[data-action="confirm-install"]').trigger('click')
    expect(wrapper.emitted('confirm')).toEqual([['s-3']])
  })

  it('with no screen to take it, says so and confirms nothing', async () => {
    state.workspaces = [{ id: 'ws-home', name: 'Home', dashboards: [{ id: 's-1', name: 'Main', locked: true }] }]
    state.activeId = 's-1'
    const wrapper = await mount()
    expect(wrapper.find('[data-testid="install-target-none"]').exists()).toBe(true)
    await wrapper.find('[data-action="confirm-install"]').trigger('click')
    expect(wrapper.emitted('confirm')).toBeUndefined()
  })
})
