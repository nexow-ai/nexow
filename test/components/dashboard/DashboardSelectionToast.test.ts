// The confirmation toast during a multi-select gesture. The distinction it has to
// keep is between the two SELECTION MODES: a "group" selection freezes the layout
// into a container, a "join" selection builds tabs. Same gesture, same toast,
// different result — so the label, the icon and the layout passed to createGroup
// all have to follow the mode or the user gets the other one.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref, type Ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import DashboardSelectionToast from '~/components/dashboard/DashboardSelectionToast.vue'

interface SelectionState {
  active: Ref<boolean>
  isMulti: Ref<boolean>
  mode: Ref<string>
  selectedIds: Ref<string[]>
  clear: ReturnType<typeof vi.fn>
  createGroup: ReturnType<typeof vi.fn>
}

const { state } = vi.hoisted(() => ({
  state: { clear: vi.fn(), createGroup: vi.fn() } as unknown as SelectionState
}))
state.active = ref(true)
state.isMulti = ref(true)
state.mode = ref('group')
state.selectedIds = ref(['w1', 'w2'])

mockNuxtImport('useWidgetSelection', () => () => ({
  active: state.active,
  isMulti: state.isMulti,
  mode: state.mode,
  selectedIds: state.selectedIds,
  clear: state.clear
}))
vi.mock('~/composables/widgets/useDashboards', () => ({
  useDashboards: () => ({ createGroup: state.createGroup })
}))

beforeEach(() => {
  state.active.value = true
  state.isMulti.value = true
  state.mode.value = 'group'
  state.selectedIds.value = ['w1', 'w2']
  vi.clearAllMocks()
})

const mount = (props: Record<string, unknown> = {}) =>
  mountSuspended(DashboardSelectionToast, { props: { dashboardId: 'd1', ...props } })

const confirm = (w: Awaited<ReturnType<typeof mount>>) =>
  w.findAllComponents({ name: 'UButton' }).at(-1)!

describe('DashboardSelectionToast', () => {
  it('appears only while a selection gesture is running', async () => {
    const live = await mount()
    expect(live.text()).toContain('2 selected')

    state.active.value = false
    const idle = await mount()
    expect(idle.find('div').exists()).toBe(false)
  })

  // A locked screen cannot be rearranged, so offering to group on it would be a
  // button that does nothing.
  it('stays out of the way on a locked screen', async () => {
    const wrapper = await mount({ locked: true })

    expect(wrapper.find('div').exists()).toBe(false)
  })

  it('counts what is selected', async () => {
    state.selectedIds.value = ['w1', 'w2', 'w3']
    const wrapper = await mount()

    expect(wrapper.text()).toContain('3 selected')
  })

  it('abandons the gesture on cancel', async () => {
    const wrapper = await mount()
    await wrapper.findAll('button').find(b => b.text().includes('Cancel'))!.trigger('click')

    expect(state.clear).toHaveBeenCalled()
    expect(state.createGroup).not.toHaveBeenCalled()
  })

  describe('a group selection', () => {
    it('offers to freeze the selection into a container', async () => {
      const wrapper = await mount()

      expect(confirm(wrapper).props('label')).toBe('Create Group')
      expect(confirm(wrapper).props('icon')).toBe('i-lucide-group')
    })

    it('creates a frozen-layout container on the screen it was started from', async () => {
      const wrapper = await mount({ dashboardId: 'd7' })
      await confirm(wrapper).trigger('click')

      expect(state.createGroup).toHaveBeenCalledWith(['w1', 'w2'], 'd7', 'group')
      expect(state.clear).toHaveBeenCalled()
    })
  })

  describe('a join selection', () => {
    beforeEach(() => {
      state.mode.value = 'join'
    })

    it('offers tabs rather than a group', async () => {
      const wrapper = await mount()

      expect(confirm(wrapper).props('label')).toBe('Create Join')
      expect(confirm(wrapper).props('icon')).toBe('i-lucide-columns-3')
    })

    it('creates a tabs container', async () => {
      const wrapper = await mount()
      await confirm(wrapper).trigger('click')

      expect(state.createGroup).toHaveBeenCalledWith(['w1', 'w2'], 'd1', 'tabs')
    })
  })

  describe('with only one widget picked', () => {
    beforeEach(() => {
      state.isMulti.value = false
      state.selectedIds.value = ['w1']
    })

    // A container of one is not a container; the gesture is still in progress.
    it('cannot be confirmed', async () => {
      const wrapper = await mount()

      expect(confirm(wrapper).props('disabled')).toBe(true)
    })

    it('creates nothing even if the click gets through', async () => {
      const wrapper = await mount()
      await confirm(wrapper).trigger('click')

      expect(state.createGroup).not.toHaveBeenCalled()
      expect(state.clear).not.toHaveBeenCalled()
    })
  })

  // The canvas puts a shield over everything during a selection gesture; the
  // toast has to sit above it or its own buttons are unclickable.
  it('sits above the canvas selection shield', async () => {
    const wrapper = await mount()

    expect(wrapper.find('div').classes()).toContain('z-[60]')
  })
})
