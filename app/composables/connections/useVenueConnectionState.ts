// What the catalog SHOWS as a venue's connection state — useConnections' answer, plus
// the set of venues holding a saved credential for the panel's Connected shelf.

import { useConnections } from '~/composables/connections/useConnections'

export function useVenueConnectionState() {
  const { connections, connectionsForVenue, isVenueConnected } = useConnections()

  /** Every venue holding a saved credential — what the panel's Connected shelf lists.
   *  Keyless venues are left out on purpose: they count as connected with zero setup,
   *  and listing them would bury the venues the user actually added. */
  function savedVenueIds(): Set<string> {
    return new Set(Object.values(connections.value).map((c) => c.venueId))
  }

  return { connectionCount: (venueId: string) => connectionsForVenue(venueId).length, connected: isVenueConnected, savedVenueIds }
}
