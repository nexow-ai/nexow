export function useConnectorsPanel() {
  const connectorsOpen = useState('nexow-connectors-open', () => false)
  // The venue whose detail (docs + accounts) is open in the panel, or null for
  // the catalog list. Shared so a card click anywhere can drive the panel.
  const selectedVenueId = useState<string | null>('nexow-connectors-selected', () => null)
  return { connectorsOpen, selectedVenueId }
}
