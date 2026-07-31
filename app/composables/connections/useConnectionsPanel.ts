import { isConnectionsTab, venueMatchesTab, getVenue, type ConnectionsTab } from '~/connections/connectionCatalog'

let _tabWatchInitialized = false

export function useConnectionsPanel() {
  const connectionsOpen = usePersistedBooleanState('nexow-connectors-open')
  // The venue whose detail (docs + accounts) is open in the panel, or null for
  // the catalog list. Shared so a card click anywhere can drive the panel.
  const selectedVenueId = usePersistedNullableStringState('nexow-connectors-selected')
  const connectionsTab = usePersistedStringState<ConnectionsTab>(
    'nexow-connectors-tab',
    'finance',
    isConnectionsTab
  )
  // Panel-level search — it reaches across every tab, so it lives above the tab
  // strip rather than inside one tab's body. Deliberately not persisted: a stale
  // query on reopen would silently hide most of the catalog.
  const connectionsSearch = useState('nexow-connectors-search', () => '')

  // Close venue detail when switching to a tab that doesn't include the selection.
  if (import.meta.client && !_tabWatchInitialized) {
    _tabWatchInitialized = true
    watch(connectionsTab, (tab) => {
      const id = selectedVenueId.value
      if (!id) return
      const venue = getVenue(id)
      if (!venue || !venueMatchesTab(venue, tab)) selectedVenueId.value = null
    })
  }

  return { connectionsOpen, selectedVenueId, connectionsTab, connectionsSearch }
}
