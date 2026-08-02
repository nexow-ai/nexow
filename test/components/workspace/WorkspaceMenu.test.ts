// The compact workspace list for a popover — the phone's stand-in for the
// vertical rail. Its only real responsibility beyond switching is the avatar
// letter: a workspace can have an emoji icon, a name, or a name that is nothing
// but spaces, and an empty tile in the list is indistinguishable from a broken
// row.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import WorkspaceMenu from '~/components/workspace/WorkspaceMenu.vue'

const { store } = vi.hoisted(() => ({
  store: {
    workspaces: [] as unknown[],
    activeWorkspaceId: 'ws1',
    setActiveWorkspace: vi.fn(),
    addWorkspace: vi.fn()
  }
}))

mockNuxtImport('useDashboards', () => () => ({
  workspaces: ref(store.workspaces),
  activeWorkspaceId: ref(store.activeWorkspaceId),
  setActiveWorkspace: store.setActiveWorkspace,
  addWorkspace: store.addWorkspace
}))

const ws = (id: string, name: string, icon?: string) =>
  ({ id, name, dashboards: [], activeDashboardId: '', ...(icon ? { icon } : {}) })

beforeEach(() => {
  store.workspaces = [ws('ws1', 'Desk'), ws('ws2', 'Research')]
  store.activeWorkspaceId = 'ws1'
  vi.clearAllMocks()
})

const mount = () => mountSuspended(WorkspaceMenu)
const rows = (w: Awaited<ReturnType<typeof mount>>) => w.findAll('button')

describe('WorkspaceMenu', () => {
  it('lists every workspace by name', async () => {
    const wrapper = await mount()

    expect(wrapper.text()).toContain('Desk')
    expect(wrapper.text()).toContain('Research')
  })

  it('highlights the one you are in', async () => {
    const wrapper = await mount()

    expect(rows(wrapper)[0]!.classes()).toContain('bg-elevated')
    expect(rows(wrapper)[1]!.classes()).not.toContain('bg-elevated')
  })

  // The menu is a popover; switching has to close it, which is what `select` is.
  it('switches workspace and asks to be dismissed', async () => {
    const wrapper = await mount()
    await rows(wrapper)[1]!.trigger('click')

    expect(store.setActiveWorkspace).toHaveBeenCalledWith('ws2')
    expect(wrapper.emitted('select')).toHaveLength(1)
  })

  it('adds a workspace and dismisses', async () => {
    const wrapper = await mount()
    await rows(wrapper).at(-1)!.trigger('click')

    expect(store.addWorkspace).toHaveBeenCalled()
    expect(wrapper.emitted('select')).toHaveLength(1)
  })

  describe('the avatar letter', () => {
    it('prefers the workspace\'s own icon', async () => {
      store.workspaces = [ws('ws1', 'Desk', '📈')]
      const wrapper = await mount()

      expect(rows(wrapper)[0]!.text()).toContain('📈')
    })

    it('falls back to the first letter of the name, upcased', async () => {
      store.workspaces = [ws('ws1', 'research')]
      const wrapper = await mount()

      expect(rows(wrapper)[0]!.text()).toContain('R')
    })

    it('ignores leading whitespace when picking the letter', async () => {
      store.workspaces = [ws('ws1', '   desk')]
      const wrapper = await mount()

      expect(rows(wrapper)[0]!.text()).toContain('D')
    })

    // A blank tile reads as a broken row rather than an unnamed workspace.
    it('marks a nameless workspace rather than leaving the tile blank', async () => {
      store.workspaces = [ws('ws1', '   ')]
      const wrapper = await mount()

      expect(rows(wrapper)[0]!.text()).toContain('?')
    })
  })

  // A fresh account has one workspace; the add row is what makes the menu useful
  // at that point, so it must never be conditional on having several.
  it('always offers the add row', async () => {
    store.workspaces = []
    const wrapper = await mount()

    expect(wrapper.text()).toContain('Add workspace')
    expect(rows(wrapper)).toHaveLength(1)
  })
})
