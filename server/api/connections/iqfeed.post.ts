// IQFeed (DTN) historical-data proxy. Like Interactive Brokers, IQFeed has no
// public host: the user runs DTN's IQConnect client on their OWN machine, which
// exposes raw TCP sockets on loopback. The browser can't open raw sockets, so the
// client forwards a Historical command here and this route reaches the local
// Lookup port (default 9100) server-side — which works when Nexow is self-hosted
// alongside IQConnect.
//
// We only relay one Historical command + its request id and return the parsed CSV
// rows. The host is restricted to loopback and the command to the `H…` lookup
// verbs (no admin / streaming protocols) — see server/utils/iqfeed.ts.

import { iqfeedLookup, normalizeIqfeedRequest, type IqfeedRequest } from '../../utils/iqfeed'

export default defineEventHandler(async (event) => {
  const body = await readBody<Partial<IqfeedRequest>>(event)

  let req: IqfeedRequest
  try {
    req = normalizeIqfeedRequest(body)
  } catch (err) {
    throw createError({ statusCode: 400, statusMessage: err instanceof Error ? err.message : 'Invalid IQFeed request' })
  }

  try {
    const rows = await iqfeedLookup(req)
    return { rows }
  } catch (err) {
    throw createError({ statusCode: 502, statusMessage: err instanceof Error ? err.message : 'IQFeed request failed' })
  }
})
