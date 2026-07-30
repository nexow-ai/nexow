// @vitest-environment node
//
// LIVE open-data service verification. These venues are SERVICE connectors
// (app/connections/providers/lib/openData.ts): widgets reach them through
// ctx.data.http(), which routes through the Nitro open-HTTP proxy at
// /api/connections/http (server-side fetch — see useWidgetBridge.ts:593-614).
// So the app itself does NOT depend on venue CORS for these. The CORS
// assertions below are therefore CAPABILITY checks: every keyless service here
// verifiably serves permissive CORS today, which is what would make a future
// browser-direct ctx.data.http path possible — and a regression in one of them
// is worth knowing about. The keyed/broken services get liveness-shape checks
// only, with the reason recorded.
//
// Endpoints match the venue briefs in app/assets/connections/connections_venues.json
// and the adapters' own connect-time validate pings where those exist
// (nasa.ts, data-gov.ts, guardian.ts, fred.ts).
//
// Gated: only runs with NEXOW_LIVE=1 (hermetic CI collects + skips).

import { describe, it, expect } from 'vitest'
import { LIVE, NET, corsAllowed, liveGet } from './liveHelpers'

const nowSec = () => Math.floor(Date.now() / 1000)

describe.runIf(LIVE)('live: open-data services (keyless — data + CORS capability)', () => {
  it('open-meteo: current forecast returns a finite temperature (CORS *)', NET, async () => {
    const url = 'https://api.open-meteo.com/v1/forecast?latitude=52.52&longitude=13.41&current=temperature_2m'
    const { status, acao, json } = await liveGet(url)
    expect(status).toBe(200)
    expect(corsAllowed(acao), `open-meteo ACAO was ${acao}`).toBe(true)
    const body = json as { current?: { temperature_2m?: number; time?: string } }
    const t = body.current?.temperature_2m
    expect(Number.isFinite(t)).toBe(true)
    expect(Math.abs(t!)).toBeLessThan(60) // a sane Berlin surface temperature
  })

  it('frankfurter: latest ECB rates quote USD per EUR (CORS *)', NET, async () => {
    // NOTE (report): the legacy host api.frankfurter.app now 301-redirects;
    // the current API home is api.frankfurter.dev/v1 — the venue brief's docs
    // links still point at frankfurter.app.
    const { status, acao, json } = await liveGet('https://api.frankfurter.dev/v1/latest?base=EUR')
    expect(status).toBe(200)
    expect(corsAllowed(acao), `frankfurter ACAO was ${acao}`).toBe(true)
    const body = json as { base?: string; date?: string; rates?: Record<string, number> }
    expect(body.base).toBe('EUR')
    expect(Number.isFinite(body.rates?.USD)).toBe(true)
    expect(body.rates!.USD).toBeGreaterThan(0)
    // ECB reference rates update business-daily; 7-day slack survives holidays.
    const age = Date.now() - Date.parse(`${body.date}T00:00:00Z`)
    expect(age).toBeLessThanOrEqual(7 * 24 * 3600 * 1000)
  })

  it('world-bank: US GDP indicator rows carry numeric values (CORS *)', NET, async () => {
    const url = 'https://api.worldbank.org/v2/country/US/indicator/NY.GDP.MKTP.CD?format=json&mrv=3'
    const { status, acao, json } = await liveGet(url)
    expect(status).toBe(200)
    expect(corsAllowed(acao), `world-bank ACAO was ${acao}`).toBe(true)
    const [meta, rows] = json as [{ total?: number }, { indicator?: { id?: string }; value?: number | null }[]]
    expect(meta?.total).toBeGreaterThan(0)
    expect(Array.isArray(rows)).toBe(true)
    expect(rows.length).toBeGreaterThan(0)
    expect(rows[0]!.indicator?.id).toBe('NY.GDP.MKTP.CD')
    // The newest year can be null before release; one of the last 3 must be real.
    const numeric = rows.filter((r) => Number.isFinite(r.value as number) && (r.value as number) > 1e12)
    expect(numeric.length, 'no numeric US GDP value in the last 3 years').toBeGreaterThan(0)
  })

  it('usgs-earthquake: all_day GeoJSON feed lists fresh quakes (CORS *)', NET, async () => {
    const url = 'https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/all_day.geojson'
    const { status, acao, json } = await liveGet(url)
    expect(status).toBe(200)
    expect(corsAllowed(acao), `usgs ACAO was ${acao}`).toBe(true)
    const body = json as {
      type?: string
      metadata?: { generated?: number; title?: string }
      features?: { id?: string; properties?: { mag?: number | null; time?: number } }[]
    }
    expect(body.type).toBe('FeatureCollection')
    expect(body.metadata?.title).toMatch(/earthquake/i)
    // The feed regenerates every few minutes.
    expect(Date.now() - (body.metadata?.generated ?? 0)).toBeLessThanOrEqual(3600 * 1000)
    const features = body.features ?? []
    expect(features.length).toBeGreaterThan(0) // earth never sits still for a day
    expect(features.some((f) => Number.isFinite(f.properties?.mag as number))).toBe(true)
  })

  it('wikipedia: REST page summary serves the Bitcoin extract (CORS *)', NET, async () => {
    // liveGet sends a descriptive User-Agent per Wikimedia's UA policy.
    const { status, acao, json } = await liveGet('https://en.wikipedia.org/api/rest_v1/page/summary/Bitcoin')
    expect(status).toBe(200)
    expect(corsAllowed(acao), `wikipedia ACAO was ${acao}`).toBe(true)
    const body = json as { title?: string; extract?: string; content_urls?: unknown }
    expect(body.title).toBe('Bitcoin')
    expect((body.extract ?? '').length).toBeGreaterThan(50)
  })

  it('nager-date: 2026 US public holidays are a populated calendar (CORS *)', NET, async () => {
    const { status, acao, json } = await liveGet('https://date.nager.at/api/v3/PublicHolidays/2026/US')
    expect(status).toBe(200)
    expect(corsAllowed(acao), `nager.date ACAO was ${acao}`).toBe(true)
    const rows = json as { date?: string; localName?: string; countryCode?: string }[]
    expect(Array.isArray(rows)).toBe(true)
    expect(rows.length).toBeGreaterThanOrEqual(5)
    for (const h of rows) {
      expect(h.date).toMatch(/^2026-/)
      expect(h.localName).toBeTruthy()
    }
  })

  it('nasa: APOD answers with DEMO_KEY — the exact validate ping (CORS)', NET, async () => {
    // Same URL nasa.ts builds at connect time (DEMO_KEY: ~30 req/h/IP — this
    // suite sends exactly one).
    const url = 'https://api.nasa.gov/planetary/apod?api_key=DEMO_KEY'
    const { status, acao, json } = await liveGet(url)
    expect(status).toBe(200)
    expect(corsAllowed(acao), `nasa ACAO was ${acao}`).toBe(true)
    const body = json as { date?: string; title?: string; url?: string }
    expect(body.date).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(body.title).toBeTruthy()
  })
})

describe.runIf(LIVE)('live: open-data services (keyed or drifted — liveness-shape only)', () => {
  it('data.gov: the CKAN action API is gone, so validate pings api.data.gov instead', NET, async () => {
    // EVERY catalog.data.gov CKAN action path (package_search, status_show;
    // /api/3/action and /api/action alike) answers 404 {"message":"Not Found"} —
    // data.gov replatformed off CKAN. data-gov.ts's validate() used to ping
    // exactly that URL, so connecting the venue failed for every user regardless
    // of key. It now pings the api.data.gov gateway the stored key is actually
    // for. Both halves are asserted so either side drifting is caught.
    const ckan = await liveGet('https://catalog.data.gov/api/3/action/package_search?rows=1')
    expect(ckan.status, 'data.gov CKAN API answered — drift resolved, re-review the adapter').toBe(404)

    // DEMO_KEY stands in for a user key: proves the ping endpoint is live and
    // keyed through api.data.gov the way validate() expects.
    const ok = await liveGet('https://api.data.gov/ed/collegescorecard/v1/schools?per_page=1&fields=id&api_key=DEMO_KEY')
    expect(ok.status, 'api.data.gov ping endpoint moved — validate would false-negative').toBe(200)
    expect((ok.json as { results?: unknown[] }).results?.length).toBeGreaterThan(0)

    // And an invalid key is REJECTED — so validate() actually tests the key
    // (pingOpenHttp throws on >= 400) rather than passing anything through.
    const bad = await liveGet('https://api.data.gov/ed/collegescorecard/v1/schools?per_page=1&api_key=NOT_A_REAL_KEY_xyz')
    expect(bad.status).toBe(403)
    expect(JSON.stringify(bad.json)).toMatch(/API_KEY_INVALID/i)
  })

  it('openaq: v3 is alive but keyless-impossible (401 asks for X-API-Key)', NET, async () => {
    // CAVEAT (report): OpenAQ v3 requires an X-API-Key header on every call;
    // there is no keyless read at all, so only the endpoint's 401 shape is
    // asserted. (openaq.ts validate() also can't ping upstream — the open-HTTP
    // proxy strips custom auth headers — so it only checks key presence.)
    const { status, json } = await liveGet('https://api.openaq.org/v3/locations?limit=1')
    expect(status).toBe(401)
    expect(String((json as { message?: string }).message ?? json)).toMatch(/api key/i)
  })

  it('guardian: content API is alive but keyed (401 without api-key)', NET, async () => {
    // SKIP REASON (report): a real Guardian key is required for data; the
    // shared "test" key is permanently rate-limited (observed 429), so only
    // the keyless 401 shape is asserted. guardian.ts validate() pings
    // /search?page-size=1&api-key=<key> — same endpoint, same shape.
    const { status, json } = await liveGet('https://content.guardianapis.com/search?page-size=1')
    expect(status).toBe(401)
    expect(String((json as { message?: string }).message ?? json)).toMatch(/api key/i)
  })

  it('fred: series API is alive but keyed (400 names the missing api_key)', NET, async () => {
    // SKIP REASON (report): FRED has no keyless read; fred.ts validate() pings
    // /fred/series?series_id=GDP&api_key=<key>&file_type=json. Without a key
    // the same endpoint answers 400 with an explicit api_key error — that
    // shape proves liveness + that the validate URL is still the right one.
    const { status, json } = await liveGet('https://api.stlouisfed.org/fred/series?series_id=GDP&file_type=json')
    expect(status).toBe(400)
    expect(String((json as { error_message?: string }).error_message ?? json)).toMatch(/api_key/i)
  })
})
