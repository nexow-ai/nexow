import { describe, expect, it, vi, beforeEach } from 'vitest'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { useVenueConnectorLink } from '~/composables/connections/useVenueConnectorLink'
import { useConnectionsPanel } from '~/composables/connections/useConnectionsPanel'

// One shared "take me to this connector" action, reachable from surfaces that
// are NOT the dashboard (community feed, public profile, a permalink). Two
// things have to happen together or the panel opens on the wrong shelf: the
// venue is selected AND the tab that contains it is activated — the panel closes
// any venue detail its active tab does not include.
//
// Both stubs go through vi.hoisted: mockNuxtImport hoists its factory above the
// file's own consts, and `navigateTo` is read the moment the factory runs.
const { routePath, navigateTo } = vi.hoisted(() => ({
  routePath: { value: '/' },
  navigateTo: vi.fn<(to: string) => void>()
}))
mockNuxtImport('useRoute', () => () => ({ path: routePath.value }))
mockNuxtImport('navigateTo', () => navigateTo)

describe('useVenueConnectorLink', () => {
  beforeEach(() => {
    navigateTo.mockClear()
    routePath.value = '/'
    const panel = useConnectionsPanel()
    panel.connectionsOpen.value = false
    panel.selectedVenueId.value = null
    panel.connectionsTab.value = 'finance'
  })

  it('selects the venue and switches to the tab that owns it', () => {
    const panel = useConnectionsPanel()
    const { openVenueConnector } = useVenueConnectorLink()

    openVenueConnector('metamask')

    expect(panel.selectedVenueId.value).toBe('metamask')
    expect(panel.connectionsTab.value).toBe('wallets')
    expect(panel.connectionsOpen.value).toBe(true)
  })

  it.each([
    ['binance', 'finance'],
    ['metamask', 'wallets'],
    ['browserbase', 'services'],
    ['telegram', 'socials'],
    ['postgres', 'data']
  ])('routes %s to the %s tab', (venueId, tab) => {
    const panel = useConnectionsPanel()
    useVenueConnectorLink().openVenueConnector(venueId)
    expect(panel.connectionsTab.value).toBe(tab)
    expect(panel.selectedVenueId.value).toBe(venueId)
  })

  // A provider-only id (no catalog venue) must still open the panel — on the
  // catalog list rather than a detail that doesn't exist.
  it('falls back to the catalog list for an id the catalog does not know', () => {
    const panel = useConnectionsPanel()
    panel.selectedVenueId.value = 'metamask'
    panel.connectionsTab.value = 'wallets'

    useVenueConnectorLink().openVenueConnector('not-a-venue')

    expect(panel.selectedVenueId.value).toBeNull()
    expect(panel.connectionsOpen.value).toBe(true)
    // The tab is left alone — there is no venue to derive one from.
    expect(panel.connectionsTab.value).toBe('wallets')
  })

  it('stays put when the dashboard is already the route', () => {
    useVenueConnectorLink().openVenueConnector('binance')
    expect(navigateTo).not.toHaveBeenCalled()
  })

  // The panel only mounts inside the dashboard workspace. Panel state is
  // persisted, so it is already open by the time the workspace mounts.
  it('navigates home from any other route', () => {
    routePath.value = '/u/someone'
    const panel = useConnectionsPanel()

    useVenueConnectorLink().openVenueConnector('binance')

    expect(navigateTo).toHaveBeenCalledWith('/')
    expect(panel.connectionsOpen.value).toBe(true)
    expect(panel.selectedVenueId.value).toBe('binance')
  })
})
