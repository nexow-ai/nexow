// Builds the display rows for a widget's data sources by merging the two detection
// sources: the venues the runtime bridge actually resolved to (useWidgetConnections,
// accurate) and a static scan of the widget's code (scanWidgetCode) for venues named
// before a request runs, the public APIs it reads through the keyless proxy, and any
// custom, non-bridge fetch. Shared by the single-widget header button and the group
// header (which shows one block per member). Kept out of useWidgetConnections so
// the bridge's hot path doesn't pull in useConnections.
import { getVenue, type CatalogVenue } from '~/connections/connectionCatalog'
import { scanWidgetCode, type ScannedOpenApi } from '~/connections/scanWidgetCode'
import { PROVIDERS } from '~/connections'
import { useWidgetConnections } from '~/composables/widgets/useWidgetConnections'
import { useConnections } from '~/composables/connections/useConnections'

export interface ConnRow {
  id: string
  label: string
  env: string | null
  status: string
}
export interface VenueRow {
  venueId: string
  venue: CatalogVenue | undefined
  name: string
  keyless: boolean
  connections: ConnRow[]
}
export interface WidgetConnectionRows {
  venues: VenueRow[]
  /**
   * Public endpoints read through the keyless ctx.data.http()/ctx.data.asset() proxy.
   *
   * They have no venue, no key and no connection row, so nothing above could see them
   * — a widget built entirely on open data looked, to every "what is this wired to?"
   * surface, like a widget wired to nothing.
   */
  openApis: ScannedOpenApi[]
  custom: { hosts: string[] } | null
}

export function useWidgetConnectionRows() {
  const { usageFor } = useWidgetConnections()
  const { connectionsForVenue } = useConnections()

  function buildRows(widgetId: string, code: string, storedVenueIds?: string[]): WidgetConnectionRows {
    const ids = new Set<string>()
    for (const u of usageFor(widgetId)) ids.add(u.venueId)
    const scan = scanWidgetCode(code)
    // Only trust static provider literals — or publish-time stored ids from a
    // shared artifact — that name a real venue/provider.
    for (const id of [...scan.venueIds, ...(storedVenueIds ?? [])]) {
      if (PROVIDERS[id] || getVenue(id)) ids.add(id)
    }

    const venues = [...ids].map((venueId): VenueRow => {
      const venue = getVenue(venueId)
      const provider = PROVIDERS[venueId]
      const conns = connectionsForVenue(venueId)
      return {
        venueId,
        venue,
        name: venue?.name ?? provider?.name ?? venueId,
        // Keyless venues (e.g. Binance public data) have no stored connection.
        keyless: !!provider && !provider.requiresKey && conns.length === 0,
        connections: conns.map((c) => ({
          id: c.id,
          label: c.label,
          env: c.environment,
          status: c.status
        }))
      }
    })

    return { venues, openApis: scan.openApis, custom: scan.custom }
  }

  return { buildRows }
}
