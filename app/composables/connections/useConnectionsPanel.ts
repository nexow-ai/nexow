export function useConnectionsPanel() {
  const connectionsOpen = usePersistedBooleanState('nexow-connectors-open')
  // The venue whose detail (docs + accounts) is open in the panel, or null for
  // the catalog list. Shared so a card click anywhere can drive the panel.
  const selectedVenueId = usePersistedNullableStringState('nexow-connectors-selected')
  return { connectionsOpen, selectedVenueId }
}
