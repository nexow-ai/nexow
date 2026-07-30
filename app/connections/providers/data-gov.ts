// Data.gov — the free api.data.gov key. Service connector; the key is stored on
// connect and widgets call the federal APIs behind that gateway via ctx.data.http().
//
// WHAT THIS KEY ACTUALLY OPENS. api.data.gov is a shared API-key gateway: ONE key
// authenticates dozens of federal APIs hosted behind it (College Scorecard, NREL,
// FEC, Regulations.gov, NASA's api.nasa.gov, …). It is not a single dataset API.
//
// WHY THE PING MOVED. The connect check used to call catalog.data.gov's CKAN
// action API (/api/3/action/package_search). data.gov replatformed off CKAN and
// every /api/3/action/* path now answers 404 `{"message":"Not Found"}` regardless
// of key — so validate could NEVER succeed and the venue was impossible to
// connect. The catalog site still serves HTML, but no JSON search API replaced it.
// The ping therefore goes to an api.data.gov-fronted endpoint instead, which is
// what the stored credential is actually for: a bad key earns a 403
// `API_KEY_INVALID` there, so the check tests the thing we're storing.

import { openDataProvider, pingOpenHttp } from './lib/openData'

/** A cheap, stable api.data.gov-fronted read used only to prove the key works.
 *  College Scorecard is public, keyed through the same gateway, and paginated —
 *  one row is enough. */
const DATA_GOV_PING = 'https://api.data.gov/ed/collegescorecard/v1/schools'

export const dataGov = openDataProvider({
  id: 'data_gov',
  name: 'Data.gov',
  description:
    'US federal open data through the api.data.gov gateway. One free key authenticates the federal APIs behind it — College Scorecard, NREL, FEC, Regulations.gov, NASA and more — which widgets call with ctx.data.http() by adding `api_key=<your key>`. (data.gov retired its CKAN catalog search API, so dataset discovery is browse-only at catalog.data.gov.)',
  requiresKey: true,
  async validate({ apiKey }) {
    if (!apiKey?.trim()) throw new Error('api.data.gov key is required')
    const url = `${DATA_GOV_PING}?per_page=1&fields=id&api_key=${encodeURIComponent(apiKey.trim())}`
    await pingOpenHttp(url)
    return {}
  }
})
