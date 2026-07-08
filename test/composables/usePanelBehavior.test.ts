import { describe, expect, it, beforeEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { defineComponent, nextTick } from 'vue'

function resetOverlayState(viewport = 1200) {
  useState('nexow-panels-overlay-forced').value = false
  useState('nexow-panels-viewport-w').value = viewport
}

describe('usePanelBehavior overlay auto-force', () => {
  beforeEach(() => {
    localStorage.clear()
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      writable: true,
      value: 1200
    })
  })

  it('forces overlay when several panels open would cramp the header in push mode', async () => {
    localStorage.setItem('nexow-panels-switcher', 'false')
    localStorage.setItem('nexow-panels-overlay', 'false')
    localStorage.setItem('nexow-connectors-open', 'true')
    localStorage.setItem('nexow-library-open', 'true')
    localStorage.setItem('nexow-bots-open', 'true')

    const Probe = defineComponent({
      setup() {
        resetOverlayState()
        const { overlayActive, overlayLocked, panelOverlay } = usePanelBehavior()
        return { overlayActive, overlayLocked, panelOverlay }
      },
      template: '<span>{{ overlayActive }}-{{ overlayLocked }}-{{ panelOverlay }}</span>'
    })

    const wrapper = await mountSuspended(Probe)
    await nextTick()
    expect(wrapper.text()).toBe('true-true-false')
  })

  it('releases forced overlay once enough panels close', async () => {
    localStorage.setItem('nexow-panels-switcher', 'false')
    localStorage.setItem('nexow-panels-overlay', 'false')
    localStorage.setItem('nexow-connectors-open', 'true')
    localStorage.setItem('nexow-library-open', 'true')
    localStorage.setItem('nexow-bots-open', 'true')

    const Probe = defineComponent({
      setup() {
        resetOverlayState()
        const { connectionsOpen } = useConnectionsPanel()
        const { libraryOpen } = useWidgetLibrary()
        const { overlayActive, overlayLocked } = usePanelBehavior()
        async function closeTwo() {
          connectionsOpen.value = false
          libraryOpen.value = false
          await nextTick()
        }
        return { overlayActive, overlayLocked, closeTwo }
      },
      template: '<button @click="closeTwo">{{ overlayActive }}-{{ overlayLocked }}</button>'
    })

    const wrapper = await mountSuspended(Probe)
    await nextTick()
    expect(wrapper.text()).toBe('true-true')

    await wrapper.find('button').trigger('click')
    await nextTick()
    expect(wrapper.text()).toBe('false-false')
  })

  it('does not lock overlay when the user already enabled it', async () => {
    localStorage.setItem('nexow-panels-switcher', 'false')
    localStorage.setItem('nexow-panels-overlay', 'true')
    localStorage.setItem('nexow-connectors-open', 'true')
    localStorage.setItem('nexow-library-open', 'true')
    localStorage.setItem('nexow-bots-open', 'true')

    const Probe = defineComponent({
      setup() {
        resetOverlayState()
        const { overlayActive, overlayLocked } = usePanelBehavior()
        return { overlayActive, overlayLocked }
      },
      template: '<span>{{ overlayActive }}-{{ overlayLocked }}</span>'
    })

    const wrapper = await mountSuspended(Probe)
    await nextTick()
    expect(wrapper.text()).toBe('true-false')
  })
})
