// The "In other tabs" section of the panel-wide search. Searching from the
// Markets tab has to surface a Postgres match too — otherwise the search silently
// pretends the venue does not exist.
//
// The subtlety is what a cross-tab card DOES when clicked. The panel closes any
// detail its active tab does not contain, so opening the venue without switching
// tabs first would flash the detail open and immediately shut it. Both writes
// have to happen, tab first.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref, type Ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import CatalogCrossTab from '~/components/connections/CatalogCrossTab.vue'
import type { CatalogVenue, CrossTabMatches } from '~/connections/connectionCatalog'

interface PanelState {
  selectedVenueId: Ref<string | null>
  connectionsTab: Ref<string>
  connectionsFor: ReturnType<typeof vi.fn>
  isConnected: ReturnType<typeof vi.fn>
}

const { state } = vi.hoisted(() => ({
  state: {
    connectionsFor: vi.fn(() => []),
    isConnected: vi.fn(() => false)
  } as unknown as PanelState
}))
state.selectedVenueId = ref<string | null>(null)
state.connectionsTab = ref('finance')

vi.mock('~/composables/connections/useConnectionsPanel', () => ({
  useConnectionsPanel: () => ({
    selectedVenueId: state.selectedVenueId,
    connectionsTab: state.connectionsTab
  })
}))
vi.mock('~/composables/connections/useConnections', () => ({
  useConnections: () => ({
    connectionsForVenue: state.connectionsFor,
    isVenueConnected: state.isConnected
  })
}))

const venue = (id: string, name = id): CatalogVenue =>
  ({ id, name, kind: 'db', tags: [] }) as unknown as CatalogVenue

const group = (tab: string, venues: CatalogVenue[]): CrossTabMatches =>
  ({ tab, venues }) as unknown as CrossTabMatches

beforeEach(() => {
  state.selectedVenueId.value = null
  state.connectionsTab.value = 'finance'
  vi.clearAllMocks()
  state.connectionsFor.mockReturnValue([])
  state.isConnected.mockReturnValue(false)
})

const mount = (props: Record<string, unknown> = {}) =>
  mountSuspended(CatalogCrossTab, {
    props: { groups: [], ...props },
    global: { stubs: { ConnectionsVenueCard: true } }
  })

const cards = (w: Awaited<ReturnType<typeof mount>>) => w.findAllComponents({ name: 'ConnectionsVenueCard' })

describe('CatalogCrossTab', () => {
  // Nothing elsewhere means no section — an empty "In other tabs" heading over
  // blank space reads as a failed search.
  it('renders nothing when there are no matches elsewhere', async () => {
    const wrapper = await mount()

    expect(wrapper.text()).toBe('')
  })

  it('heads the section and names each owning tab', async () => {
    const wrapper = await mount({
      groups: [group('data', [venue('postgres')]), group('wallets', [venue('metamask')])]
    })

    expect(wrapper.text()).toContain('In other tabs')
    expect(wrapper.text()).toContain('Databases')
    expect(wrapper.text()).toContain('Wallets')
  })

  it('counts the matches per tab', async () => {
    const wrapper = await mount({
      groups: [group('data', [venue('postgres'), venue('mysql'), venue('clickhouse')])]
    })

    expect(wrapper.text()).toContain('3')
    expect(cards(wrapper)).toHaveLength(3)
  })

  // The section reuses the hosting list's grid so cross-tab cards line up with
  // the in-tab ones rather than reflowing at the boundary.
  it.each([
    [1, 'flex-col'],
    [2, 'grid-cols-2'],
    [3, 'grid-cols-3']
  ])('matches a %i-column host grid', async (gridCols, expected) => {
    const wrapper = await mount({ groups: [group('data', [venue('postgres')])], gridCols })

    // The heading row shares the gap class; the card container is the last one.
    expect(wrapper.findAll('.gap-1\\.5').at(-1)!.classes()).toContain(expected)
  })

  it('passes the host\'s card layout through', async () => {
    const wrapper = await mount({ groups: [group('data', [venue('postgres')])], layout: 'tile' })

    expect(cards(wrapper)[0]!.props('layout')).toBe('tile')
  })

  it('shows each venue\'s connection state, like the in-tab cards do', async () => {
    state.connectionsFor.mockReturnValue([{ id: 'c1' }, { id: 'c2' }])
    state.isConnected.mockReturnValue(true)
    const wrapper = await mount({ groups: [group('data', [venue('postgres')])] })

    expect(cards(wrapper)[0]!.props('connectionCount')).toBe(2)
    expect(cards(wrapper)[0]!.props('connected')).toBe(true)
  })

  describe('opening a cross-tab venue', () => {
    // The panel closes a detail its active tab does not contain, so the tab has
    // to move with the selection or the detail opens and immediately shuts.
    it('switches to the venue\'s own tab as well as selecting it', async () => {
      const wrapper = await mount({ groups: [group('data', [venue('postgres')])] })

      cards(wrapper)[0]!.vm.$emit('select')

      expect(state.selectedVenueId.value).toBe('postgres')
      expect(state.connectionsTab.value).not.toBe('finance')
    })

    it('opens the card that was clicked, not the first in the group', async () => {
      const wrapper = await mount({
        groups: [group('data', [venue('postgres'), venue('clickhouse')])]
      })

      cards(wrapper)[1]!.vm.$emit('select')

      expect(state.selectedVenueId.value).toBe('clickhouse')
    })
  })
})
