// The right-click card on a top-level panel. Everything it shows is DERIVED from
// PANEL_ACTIONS + i18n, which is the point: adding a panel to the registry is
// enough, with no per-panel wiring here. So the tests worth having are the ones
// that would catch that derivation breaking — a panel whose id is not in the
// registry must render an empty menu rather than a card full of `undefined`.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref, type Ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import PanelInfoMenu from '~/components/ui/PanelInfoMenu.vue'

// Nuxt UI's ContextMenuItem is generic enough that a Ref of it blows the type
// instantiation depth; the menu is data here, so a plain shape is enough.
interface MenuItem {
  label?: string
  icon?: string
  type?: string
  onSelect?: (e: Event) => void
}

interface MenuState {
  open: Ref<boolean>
  x: Ref<number>
  y: Ref<number>
  behaviorItems: Ref<MenuItem[]>
  close: ReturnType<typeof vi.fn>
  setPanelOpen: ReturnType<typeof vi.fn>
  toggle: ReturnType<typeof vi.fn>
  openSettings: ReturnType<typeof vi.fn>
  showReportBug: ReturnType<typeof vi.fn>
}

const { state } = vi.hoisted(() => ({
  state: {
    close: vi.fn(),
    setPanelOpen: vi.fn(),
    toggle: vi.fn(),
    openSettings: vi.fn(),
    showReportBug: vi.fn()
  } as unknown as MenuState
}))
state.open = ref(true)
state.x = ref(120)
state.y = ref(80)
state.behaviorItems = ref<MenuItem[]>([{ label: 'Keep open', type: 'checkbox' }])

mockNuxtImport('usePanelInfoMenu', () => () => ({
  open: state.open,
  x: state.x,
  y: state.y,
  close: state.close
}))
mockNuxtImport('usePanelBehavior', () => () => ({ setPanelOpen: state.setPanelOpen }))
mockNuxtImport('usePanels', () => () => ({ toggle: state.toggle }))
mockNuxtImport('useSettings', () => () => ({ openSettings: state.openSettings }))
mockNuxtImport('usePanelBehaviorMenuItems', () => () => ({ behaviorItems: state.behaviorItems }))
mockNuxtImport('useReportBugModal', () => () => ({ show: state.showReportBug }))

beforeEach(() => {
  state.open.value = true
  state.x.value = 120
  state.y.value = 80
  state.behaviorItems.value = [{ label: 'Keep open', type: 'checkbox' }]
  vi.clearAllMocks()
})

const mount = (panelId = 'library') =>
  mountSuspended(PanelInfoMenu, { props: { panelId } })

const menu = (w: Awaited<ReturnType<typeof mount>>) => w.findComponent({ name: 'UiContextMenu' })
const groups = (w: Awaited<ReturnType<typeof mount>>) => menu(w).props('items') as MenuItem[][]
const flat = (w: Awaited<ReturnType<typeof mount>>) => groups(w).flat()
const item = (w: Awaited<ReturnType<typeof mount>>, label: string) =>
  flat(w).find(i => i.label === label)!

describe('PanelInfoMenu', () => {
  it('opens where the right-click landed', async () => {
    const wrapper = await mount()

    expect(menu(wrapper).props('open')).toBe(true)
    expect(menu(wrapper).props('x')).toBe(120)
    expect(menu(wrapper).props('y')).toBe(80)
  })

  it('closes through the shared overlay', async () => {
    const wrapper = await mount()

    menu(wrapper).vm.$emit('close')
    expect(state.close).toHaveBeenCalled()
  })

  // The header is what makes this an INFO card rather than a bare action list.
  it('heads the card with the panel\'s icon, name and description from the registry', async () => {
    const wrapper = await mount()
    const header = menu(wrapper).props('header') as { icon: string, title: string, description: string }

    expect(header.title).toBe('Widgets')
    expect(header.description).toBe('Browse widgets, groups and wires to add to your dashboard.')
    expect(header.icon).toMatch(/^i-/)
  })

  // A panel id that is not in the registry has no icon, name or description —
  // rendering the card anyway would show a header full of missing keys.
  it('renders nothing for a panel that is not in the registry', async () => {
    const wrapper = await mount('not-a-panel')

    expect(menu(wrapper).props('header')).toBeUndefined()
    expect(groups(wrapper)).toEqual([])
  })

  describe('the actions', () => {
    // Closing and hiding are different: one collapses the panel now, the other
    // removes its button from the bar until it is re-enabled.
    it('closes the panel without touching the panel bar', async () => {
      const wrapper = await mount()

      item(wrapper, 'Close panel').onSelect?.(new Event('select'))
      expect(state.setPanelOpen).toHaveBeenCalledWith('library', false)
      expect(state.toggle).not.toHaveBeenCalled()
    })

    it('hides the panel\'s button from the bar', async () => {
      const wrapper = await mount()

      item(wrapper, 'Hide from panel bar').onSelect?.(new Event('select'))
      expect(state.toggle).toHaveBeenCalledWith('library')
    })

    it('omits hide for a panel that has no header button', async () => {
      const wrapper = await mount('bots')

      expect(flat(wrapper).some(i => i.label === 'Hide from panel bar')).toBe(false)
      item(wrapper, 'Close panel').onSelect?.(new Event('select'))
      expect(state.setPanelOpen).toHaveBeenCalledWith('bots', false)
    })

    // The Appearance tab is gone; General is where the panel behaviour toggles
    // actually live, so this must not send anyone to a tab that no longer exists.
    it('jumps to the settings tab that owns panel behaviour', async () => {
      const wrapper = await mount()

      item(wrapper, 'Panel settings…').onSelect?.(new Event('select'))
      expect(state.openSettings).toHaveBeenCalledWith('general')
    })

    it('offers the bug reporter', async () => {
      const wrapper = await mount()

      item(wrapper, 'Report a bug').onSelect?.(new Event('select'))
      expect(state.showReportBug).toHaveBeenCalled()
    })

    // The behaviour toggles are owned elsewhere and spliced in as their own group,
    // so the separators land between kinds of action rather than arbitrarily.
    it('splices the shared behaviour toggles in as their own group', async () => {
      state.behaviorItems.value = [
        { label: 'Keep open', type: 'checkbox' },
        { label: 'Overlay canvas', type: 'checkbox' }
      ]
      const wrapper = await mount()

      expect(groups(wrapper)[1]).toEqual(state.behaviorItems.value)
      expect(groups(wrapper)).toHaveLength(4)
    })

    // The card already has its own bug entry; the overlay's built-in one would
    // duplicate it.
    it('suppresses the overlay\'s own bug entry', async () => {
      const wrapper = await mount()

      expect(menu(wrapper).props('showReportBug')).toBe(false)
      expect(flat(wrapper).filter(i => i.label === 'Report a bug')).toHaveLength(1)
    })
  })
})
