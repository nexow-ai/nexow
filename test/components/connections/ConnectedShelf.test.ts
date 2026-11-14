// The Connectors panel's "Connected" shelf: every venue with a saved credential,
// across every tab, as a logo-only square. The accordion mirrors the Account
// panel's on-device accounts list; a tile click must land on the venue's detail
// even when it lives on another tab (tab first, then the venue — the panel shuts
// a detail its active tab does not contain).

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { nextTick, ref, type Ref } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import ConnectedShelf from '~/components/connections/ConnectedShelf.vue'
import { usePersistedBooleanState } from '~/composables/ui-chrome/usePersistedState'

const { state } = vi.hoisted(() => ({
  state: {
    saved: new Set<string>(),
    order: [] as string[]
  } as {
    saved: Set<string>
    order: string[]
    selectedVenueId: Ref<string | null>
    connectionsTab: Ref<string>
  }
}))
state.selectedVenueId = ref<string | null>(null)
state.connectionsTab = ref('finance')

vi.mock('~/composables/connections/useConnectionsPanel', () => ({
  useConnectionsPanel: () => ({
    selectedVenueId: state.selectedVenueId,
    connectionsTab: {
      get value() { return state.connectionsTab.value },
      set value(v: string) {
        state.order.push(`tab:${v}`)
        state.connectionsTab.value = v
      }
    }
  })
}))
vi.mock('~/composables/connections/useConnections', () => ({
  useConnections: () => ({ ensureLoaded: vi.fn() })
}))
vi.mock('~/composables/connections/useVenueConnectionState', () => ({
  useVenueConnectionState: () => ({ savedVenueIds: () => state.saved })
}))

beforeEach(() => {
  state.saved = new Set()
  state.order = []
  state.selectedVenueId.value = null
  state.connectionsTab.value = 'finance'
  usePersistedBooleanState('nexow-connectors-shelf-expanded', true).value = true
})

const mount = () => mountSuspended(ConnectedShelf)
const tiles = (w: Awaited<ReturnType<typeof mount>>) => w.findAll('.shelf-tile')

describe('ConnectedShelf', () => {
  // An empty accordion reading "Connected 0" is chrome noise over the catalog.
  it('renders nothing while no venue holds a saved credential', async () => {
    const wrapper = await mount()
    expect(wrapper.find('.shelf-grid').exists()).toBe(false)
  })

  it('lists each connected venue as a logo square, in catalog (alphabetical) order', async () => {
    state.saved = new Set(['oanda', 'metamask', 'postgres'])
    const wrapper = await mount()

    const labels = tiles(wrapper).map((t) => t.attributes('aria-label'))
    expect(labels).toEqual(['MetaMask', 'OANDA', 'PostgreSQL'])
    // Logo only on the tile; the name lives on the hover glass.
    for (const tile of tiles(wrapper)) {
      expect(tile.find('img').exists()).toBe(true)
      expect(tile.find('.shelf-glass .shelf-name').exists()).toBe(true)
    }
    expect(wrapper.text()).toContain('3')
  })

  it('opens the venue detail on its own tab — tab first, then the venue', async () => {
    state.saved = new Set(['oanda', 'metamask'])
    const wrapper = await mount()

    await tiles(wrapper)[0]!.trigger('click')
    expect(state.connectionsTab.value).toBe('wallets')
    expect(state.selectedVenueId.value).toBe('metamask')
    expect(state.order).toEqual(['tab:wallets'])

    await nextTick()
    expect(tiles(wrapper)[0]!.attributes('aria-current')).toBe('true')
    expect(tiles(wrapper)[1]!.attributes('aria-current')).toBeUndefined()
  })

  it('collapses like the accounts list: toggle flips aria-expanded and takes tiles out of tab order', async () => {
    state.saved = new Set(['oanda'])
    const wrapper = await mount()
    const toggle = wrapper.find('button[aria-expanded]')

    expect(toggle.attributes('aria-expanded')).toBe('true')
    expect(tiles(wrapper)[0]!.attributes('tabindex')).toBeUndefined()

    await toggle.trigger('click')
    expect(toggle.attributes('aria-expanded')).toBe('false')
    expect(wrapper.find('.shelf-slot').attributes('aria-hidden')).toBe('true')
    expect(tiles(wrapper)[0]!.attributes('tabindex')).toBe('-1')
  })
})
