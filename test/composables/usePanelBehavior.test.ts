import { describe, expect, it, beforeEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { defineComponent, nextTick } from 'vue'

function resetOverlayState(viewport = 1200) {
  useState('nexow-panels-viewport-w').value = viewport
  useState<string[]>('nexow-panels-open-order').value = []
}

function resetAllPanels() {
  useConnectionsPanel().connectionsOpen.value = false
  useWidgetLibrary().libraryOpen.value = false
  useBotsPanel().botsOpen.value = false
  useAgentsPanel().agentsOpen.value = false
  useCopilotPanel().copilotOpen.value = false
  useAccount().accountOpen.value = false
  useCommunity().communityOpen.value = false
  useSettings().settingsOpen.value = false
  useState<string[]>('nexow-panels-open-order').value = []
}

function resetPanelOpenState() {
  useConnectionsPanel().connectionsOpen.value = false
  useWidgetLibrary().libraryOpen.value = false
  useBotsPanel().botsOpen.value = false
  useAgentsPanel().agentsOpen.value = false
  useCopilotPanel().copilotOpen.value = false
  useAccount().accountOpen.value = false
  useCommunity().communityOpen.value = false
  useSettings().settingsOpen.value = false
}

describe('usePanelBehavior overlay auto-force', () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
    sessionStorage.clear()
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      writable: true,
      value: 1200
    })
  })

  it('forces overlay when several panels open would cramp the header in push mode', async () => {
    localStorage.setItem('nexow-panels-switcher', 'false')
    localStorage.setItem('nexow-panels-overlay', 'false')
    sessionStorage.setItem('nexow-connectors-open', 'true')
    sessionStorage.setItem('nexow-library-open', 'true')
    sessionStorage.setItem('nexow-bots-open', 'true')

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
    sessionStorage.setItem('nexow-connectors-open', 'true')
    sessionStorage.setItem('nexow-library-open', 'true')
    sessionStorage.setItem('nexow-bots-open', 'true')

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
    sessionStorage.setItem('nexow-connectors-open', 'true')
    sessionStorage.setItem('nexow-library-open', 'true')
    sessionStorage.setItem('nexow-bots-open', 'true')

    const Probe = defineComponent({
      setup() {
        resetOverlayState()
        const { overlayActive, overlayLocked, panelOverlay } = usePanelBehavior()
        panelOverlay.value = true
        return { overlayActive, overlayLocked }
      },
      template: '<span>{{ overlayActive }}-{{ overlayLocked }}</span>'
    })

    const wrapper = await mountSuspended(Probe)
    await nextTick()
    expect(wrapper.text()).toBe('true-false')
  })
})

describe('usePanelBehavior panel overflow', () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
    sessionStorage.clear()
    resetPanelOpenState()
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      writable: true,
      value: 900
    })
  })

  it('closes older panels when a new open would overflow', async () => {
    const Probe = defineComponent({
      setup() {
        resetOverlayState(900)
        resetAllPanels()
        const { panelOverlay } = usePanelBehavior()
        panelOverlay.value = true
        const { libraryOpen } = useWidgetLibrary()
        const { botsOpen } = useBotsPanel()
        const { agentsOpen } = useAgentsPanel()
        const { openPanelsWidth } = usePanelBehavior()
        async function openAgents() {
          libraryOpen.value = true
          botsOpen.value = true
          await nextTick()
          agentsOpen.value = true
          await nextTick()
        }
        return { libraryOpen, botsOpen, agentsOpen, openPanelsWidth, openAgents }
      },
      template: '<button @click="openAgents">{{ libraryOpen }}-{{ botsOpen }}-{{ agentsOpen }}-{{ openPanelsWidth }}</button>'
    })

    const wrapper = await mountSuspended(Probe)
    await wrapper.find('button').trigger('click')
    await nextTick()
    // 864 max — agents stays, bots (older) is evicted
    expect(wrapper.text()).toBe('true-false-true-740')
  })

  it('closes overflow panels after a resize drag ends', async () => {
    const Probe = defineComponent({
      setup() {
        resetOverlayState(900)
        resetAllPanels()
        const { panelOverlay } = usePanelBehavior()
        panelOverlay.value = true
        const { libraryOpen } = useWidgetLibrary()
        const { botsOpen } = useBotsPanel()
        libraryOpen.value = true
        botsOpen.value = true
        const { setWidth, isResizing, openPanelsWidth } = usePanelBehavior()
        async function widenBots() {
          isResizing.value = true
          setWidth('bots', 640)
          isResizing.value = false
          await nextTick()
        }
        return { botsOpen, openPanelsWidth, widenBots }
      },
      template: '<button @click="widenBots">{{ botsOpen }}-{{ openPanelsWidth }}</button>'
    })

    const wrapper = await mountSuspended(Probe)
    await nextTick()
    await nextTick()
    expect(wrapper.text()).toBe('true-740')

    await wrapper.find('button').trigger('click')
    await nextTick()
    // Widening bots past the budget closes it (most recent of the pair)
    expect(wrapper.text()).toBe('false-320')
  })
})
