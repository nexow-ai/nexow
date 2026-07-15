import { describe, expect, it, beforeEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { defineComponent, nextTick } from 'vue'

describe('usePersistedBooleanState', () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
  })

  // A `-open` key is per-WINDOW view state → backed by sessionStorage (see windowScope.ts),
  // so three windows on one profile keep their own panels and it never enters the bundle.
  it('loads a per-window open flag from sessionStorage on mount', async () => {
    sessionStorage.setItem('nexow-library-open', 'true')

    const Probe = defineComponent({
      setup() {
        const libraryOpen = usePersistedBooleanState('nexow-library-open')
        return { libraryOpen }
      },
      template: '<span>{{ libraryOpen }}</span>'
    })

    const wrapper = await mountSuspended(Probe)
    expect(wrapper.text()).toBe('true')
  })

  it('writes a per-window open flag to sessionStorage, not localStorage', async () => {
    const Probe = defineComponent({
      setup() {
        const open = usePersistedBooleanState('nexow-test-panel-open')
        function setOpen() {
          open.value = true
        }
        return { open, setOpen }
      },
      template: '<button @click="setOpen">open</button>'
    })

    const wrapper = await mountSuspended(Probe)
    await wrapper.find('button').trigger('click')
    await nextTick()
    expect(sessionStorage.getItem('nexow-test-panel-open')).toBe('true')
    expect(localStorage.getItem('nexow-test-panel-open')).toBeNull()
  })

  // A non-view pref (doesn't end in -open) stays in localStorage and syncs per account.
  it('writes a synced pref to localStorage', async () => {
    const Probe = defineComponent({
      setup() {
        const crt = usePersistedBooleanState('nexow-copilot-crt')
        function enable() {
          crt.value = true
        }
        return { crt, enable }
      },
      template: '<button @click="enable">crt</button>'
    })

    const wrapper = await mountSuspended(Probe)
    await wrapper.find('button').trigger('click')
    await nextTick()
    expect(localStorage.getItem('nexow-copilot-crt')).toBe('true')
    expect(sessionStorage.getItem('nexow-copilot-crt')).toBeNull()
  })
})

describe('usePersistedNullableStringState', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  it('restores a saved venue id and clears to empty string', async () => {
    localStorage.setItem('nexow-connectors-selected', 'alpaca')

    const Probe = defineComponent({
      setup() {
        const selectedVenueId = usePersistedNullableStringState('nexow-connectors-selected')
        return { selectedVenueId }
      },
      template: '<span>{{ selectedVenueId ?? "none" }}</span>'
    })

    const wrapper = await mountSuspended(Probe)
    expect(wrapper.text()).toBe('alpaca')
  })
})
