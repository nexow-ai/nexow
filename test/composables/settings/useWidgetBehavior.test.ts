import { describe, expect, it, beforeEach } from 'vitest'
import { defineComponent, nextTick } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { __resetPersistedStateBindingsForTests } from '~/composables/ui-chrome/usePersistedState'
import { useWidgetBehavior } from '~/composables/settings/useWidgetBehavior'

// `resizeNeighbors` decides whether dragging a widget's edge pushes its
// neighbours through the cascade engine or stops dead against them. It defaults
// ON — the original canvas behaviour — so an account that never opens Settings
// keeps the layout model it already learned.
describe('useWidgetBehavior', () => {
  beforeEach(() => {
    __resetPersistedStateBindingsForTests()
    localStorage.clear()
    sessionStorage.clear()
  })

  it('defaults to pushing neighbours', () => {
    expect(useWidgetBehavior().resizeNeighbors.value).toBe(true)
  })

  // The key does NOT end in `-open`, so it is a synced pref in localStorage
  // rather than per-window view state in sessionStorage.
  it('persists an opt-out to localStorage', async () => {
    const Probe = defineComponent({
      setup() {
        const { resizeNeighbors } = useWidgetBehavior()
        return { resizeNeighbors, off: () => { resizeNeighbors.value = false } }
      },
      template: '<button @click="off">{{ resizeNeighbors }}</button>'
    })

    const wrapper = await mountSuspended(Probe)
    expect(wrapper.text()).toBe('true')

    await wrapper.find('button').trigger('click')
    await nextTick()
    await nextTick()

    expect(localStorage.getItem('nexow-resize-neighbors')).toBe('false')
    expect(sessionStorage.getItem('nexow-resize-neighbors')).toBeNull()
  })

  it('restores a saved opt-out on mount', async () => {
    localStorage.setItem('nexow-resize-neighbors', 'false')

    const Probe = defineComponent({
      setup: () => useWidgetBehavior(),
      template: '<span>{{ resizeNeighbors }}</span>'
    })

    const wrapper = await mountSuspended(Probe)
    expect(wrapper.text()).toBe('false')
  })

  it('shares one flag between Settings and the boxes that read it', () => {
    useWidgetBehavior().resizeNeighbors.value = false
    expect(useWidgetBehavior().resizeNeighbors.value).toBe(false)
  })
})
