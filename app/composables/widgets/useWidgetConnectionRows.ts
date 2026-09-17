// Builds the display rows for a widget's data sources by merging the two detection
// sources: the venues the runtime bridge actually resolved to (useWidgetConnections,
// accurate) and a static scan of the widget's code (scanWidgetCode) for venues named
// before a request runs, the public APIs it reads through the keyless proxy, and any
// custom, non-bridge fetch. Shared by the single-widget header button and the group
// header (which shows one block per member). Kept out of useWidgetConnections so
// the bridge's hot path doesn't pull in useConnections.
import { getVenue, type CatalogVenue } from '~/connections/connectionCatalog'
import { scanWidgetCode, type ScannedOpenApi } from '~/connections/scanWidgetCode'
import { isUrlPin } from '~/connections/urlPin'
import { PROVIDERS } from '~/connections'
import { useWidgetConnections } from '~/composables/widgets/useWidgetConnections'
import { useWidgetChatPrefsMap, widgetPinnedIds } from '~/composables/widgets/useWidgetChatPrefs'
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
  /**
   * Endpoints the USER added to this widget (`url:` pin ids — see ~/connections/urlPin).
   *
   * The three fields above are all DERIVED from the code: they answer "what does this
   * widget do today". This one answers "what has it been given", which is the only way
   * a source can be visible BEFORE the build that uses it — and that gap is what made
   * a URL unaddable after creation. A pin stays listed once the widget calls it too:
   * it then also appears under openApis, and dropping it from here would make the row
   * the user added look like it had been forgotten.
   */
  addedUrls: string[]
}

export function useWidgetConnectionRows() {
  const { usageFor } = useWidgetConnections()
  const { connectionsForVenue } = useConnections()
  const chatPrefs = useWidgetChatPrefsMap()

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

    return {
      venues,
      openApis: scan.openApis,
      custom: scan.custom,
      addedUrls: widgetPinnedIds(chatPrefs.value, widgetId).filter(isUrlPin)
    }
  }

  return { buildRows }
}
