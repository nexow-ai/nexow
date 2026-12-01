// One shared "take me to this connector" action: opens the connections panel on
// the venue's detail (docs + connect form), switching to the tab that owns it.
// The panel only mounts inside the dashboard workspace, so from any other route
// (community feed, public profile, permalink) this navigates home first — the
// panel state is persisted, so it is already open when the workspace mounts.
import { getVenue, venueMatchesTab, type ConnectionsTab } from '~/connections/connectionCatalog'

const TABS: ConnectionsTab[] = ['finance', 'ai', 'wallets', 'services', 'socials', 'data']

export function useVenueConnectorLink() {
  const { connectionsOpen, selectedVenueId, connectionsTab } = useConnectionsPanel()
  const route = useRoute()

  function openVenueConnector(venueId: string): void {
    const venue = getVenue(venueId)
    if (venue) {
      const tab = TABS.find((t) => venueMatchesTab(venue, t))
      if (tab) connectionsTab.value = tab
      selectedVenueId.value = venueId
    } else {
      // Unknown to the catalog (provider-only id): land on the catalog list.
      selectedVenueId.value = null
    }
    connectionsOpen.value = true
    if (route.path !== '/') void navigateTo('/')
  }

  /** The connections panel on one tab's catalog (e.g. 'ai' to add a model key). */
  function openConnectorsTab(tab: ConnectionsTab): void {
    connectionsTab.value = tab
    selectedVenueId.value = null
    connectionsOpen.value = true
    if (route.path !== '/') void navigateTo('/')
  }

  return { openVenueConnector, openConnectorsTab }
}
