// Calling a venue's REAL adapter from the server, for one of the publishable
// read methods.
//
// Two features now execute a widget's data reads on behalf of somebody who is
// not the credential's owner — published data feeds (0132) and widget APIs
// (0148) — and both must route a `ctx.data` method onto the same
// MarketProvider capability the browser bridge would have used. That mapping
// existed once, inside widgetDataFeed.executeEndpoint; a second copy of it is a
// second place for a new method to be wired up wrongly, and "wrongly" here
// means either a dead endpoint or a method reachable that should not be.
//
// So it lives here, once, and both callers go through it.
//
// The allow-list is re-checked on every call even though the DB CHECK
// constraints (widget_data_endpoints_method_check,
// widget_api_endpoints_steps_shape) already enforce it upstream: this function
// takes a plain string, and a future caller that skips the constraint must not
// be able to reach a provider method by name.
//
// Reusing the browser adapters is what makes all ~91 venues available with no
// per-venue server code, and it means a served response is byte-identical to
// what the widget saw when its author built it. It works only INSIDE a request
// handler — the adapters call their own Nitro proxy with a relative URL — see
// server/plugins/internalFetchLength.ts for the one header that makes that
// resolve, and docs/profile-data-apis.md for why a scheduled task cannot.

import type { ProviderConnection } from '~/connections/providers/lib/types'
import { isPublishableDataMethod, type PublishableDataMethod } from '~/widgets/dataSignature'

export class VenueReadError extends Error {
  readonly statusCode: number
  constructor(message: string, statusCode = 503) {
    super(message)
    this.name = 'VenueReadError'
    this.statusCode = statusCode
  }
}

/**
 * Call `method` on `venueId` with `params`, using `conn`.
 *
 * `params` is passed through as the adapter's own parameter object, with
 * `provider` stamped so adapters that branch on it see the right venue. The
 * caller is responsible for having assembled `params` from a source it trusts
 * (a frozen endpoint row, or spec values resolved against a validated request).
 */
export async function callVenueRead(
  method: string,
  venueId: string,
  params: Record<string, unknown>,
  conn: ProviderConnection
): Promise<unknown> {
  if (!isPublishableDataMethod(method)) {
    throw new VenueReadError(`'${method}' is not a readable method`, 400)
  }
  const { PROVIDERS } = await import('~/connections')
  const provider = PROVIDERS[venueId]
  if (!provider) throw new VenueReadError('This data is temporarily unavailable')
  // A Fast Connector (Google sign-in, WhatsApp link) has no credential on the
  // connection row: its proxy resolves the grant from the SESSION of whoever makes
  // the request. Served on someone else's behalf, it would read the visitor's account
  // or fail — never the owner's. So it is not servable, whatever the method.
  if (provider.fastAuth) {
    throw new VenueReadError(`${provider.name} reads the signed-in user's own account and cannot be served to others`, 403)
  }

  const call = { ...params, provider: venueId } as Record<string, unknown>
  const runtime: ProviderConnection = { ...conn, providerId: venueId }

  // The same routing useWidgetBridge does, minus everything that writes.
  const fn = (() => {
    switch (method as PublishableDataMethod) {
      case 'history': return () => provider.fetchHistory(call as never, runtime)
      case 'query': return provider.query && (() => provider.query!(call as never, runtime))
      case 'sheet': return provider.fetchSheet && (() => provider.fetchSheet!(call as never, runtime))
      case 'sheetTabs': return provider.listSheetTabs && (() => provider.listSheetTabs!(call as never, runtime))
      // listCollections is the one publishable method that takes no params — it
      // lists what the connection can see, so there is nothing to vary.
      case 'collections': return provider.listCollections && (() => provider.listCollections!(runtime))
      case 'collection': return provider.getCollection && (() => provider.getCollection!(call as never, runtime))
      case 'search': return provider.vectorSearch && (() => provider.vectorSearch!(call as never, runtime))
      case 'retrieve': return provider.vectorRetrieve && (() => provider.vectorRetrieve!(call as never, runtime))
      case 'scroll': return provider.vectorScroll && (() => provider.vectorScroll!(call as never, runtime))
      case 'count': return provider.vectorCount && (() => provider.vectorCount!(call as never, runtime))
      case 'feed': return provider.fetchFeed && (() => provider.fetchFeed!(call as never, runtime))
      case 'optionsChain': return provider.fetchOptionsChain && (() => provider.fetchOptionsChain!(call as never, runtime))
      case 'economy': return provider.fetchEconomic && (() => provider.fetchEconomic!(call as never, runtime))
      case 'venueGet': return provider.restGet && (() => provider.restGet!(call as never, runtime))
      case 'customApi': return provider.restCustomApi && (() => provider.restCustomApi!(call as never, runtime))
    }
  })()

  // A venue that does not implement the capability is not an error the caller
  // caused, and saying which capability is missing would enumerate what other
  // venues can do. Same shape of refusal as an outage.
  if (!fn) throw new VenueReadError('This data is temporarily unavailable')
  return await fn()
}
