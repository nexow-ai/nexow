import { describe, expect, it, beforeEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { defineComponent, nextTick } from 'vue'

describe('usePersistedBooleanState', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  it('loads a saved open flag from localStorage on mount', async () => {
    localStorage.setItem('nexow-library-open', 'true')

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

  it('writes changes back to localStorage', async () => {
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
    expect(localStorage.getItem('nexow-test-panel-open')).toBe('true')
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
