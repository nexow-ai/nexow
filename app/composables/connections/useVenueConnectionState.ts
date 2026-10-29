// What the catalog SHOWS as a venue's connection state — useConnections' answer for
// every venue except Claude, whose key is the BYOK codegen key held by useApiKey
// rather than a stored Connection (see CLAUDE_KEY_VENUE_ID). Display-only on
// purpose: useConnections.isVenueConnected also feeds the widget builder, which
// never sees AI venues, so the special case stays out of it.

import { CLAUDE_KEY_VENUE_ID } from '~/connections/connectionCatalog'
import { useConnections } from '~/composables/connections/useConnections'
import { useApiKey } from '~/composables/codegen/useApiKey'

export function useVenueConnectionState() {
  const { connectionsForVenue, isVenueConnected } = useConnections()
  const { hasKey } = useApiKey()

  /** Saved credentials for the venue (the Claude key counts as one). */
  function connectionCount(venueId: string): number {
    if (venueId === CLAUDE_KEY_VENUE_ID) return hasKey.value ? 1 : 0
    return connectionsForVenue(venueId).length
  }

  /** Same definition as useConnections().isVenueConnected (stored account OR keyless). */
  function connected(venueId: string): boolean {
    if (venueId === CLAUDE_KEY_VENUE_ID) return hasKey.value
    return isVenueConnected(venueId)
  }

  return { connectionCount, connected }
}
