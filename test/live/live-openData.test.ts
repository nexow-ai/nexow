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
import { loadPublicApiDirectory } from '~/connections/publicApiDirectory'
import { LIVE, NET, corsAllowed, lazyShared, liveGet } from './liveHelpers'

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

  it('nominatim: forward geocoding resolves a city to coordinates (CORS *)', NET, async () => {
    // The exact URL nominatim.ts's description hands the codegen model. OSM's
    // usage policy asks for ≤1 req/s and an identifying User-Agent — liveGet
    // sends one, and this suite sends a single request.
    const { status, acao, json } = await liveGet('https://nominatim.openstreetmap.org/search?q=Berlin&format=jsonv2')
    expect(status).toBe(200)
    expect(corsAllowed(acao), `nominatim ACAO was ${acao}`).toBe(true)
    const rows = json as { lat?: string; lon?: string; display_name?: string; category?: string }[]
    expect(Array.isArray(rows)).toBe(true)
    expect(rows.length).toBeGreaterThan(0)
    const first = rows[0]!
    expect(first.display_name).toMatch(/berlin/i)
    // Coordinates arrive as STRINGS — a widget that forgets to Number() them
    // silently plots nothing, so pin that they parse to real degrees.
    const lat = Number(first.lat)
    const lon = Number(first.lon)
    expect(Number.isFinite(lat) && Number.isFinite(lon)).toBe(true)
    expect(Math.abs(lat - 52.52)).toBeLessThan(1)
    expect(Math.abs(lon - 13.4)).toBeLessThan(1)
  })

  it('opensky: anonymous state vectors are live — but NOT browser-readable', NET, async () => {
    // A bounding box over Switzerland/the Alps: always some traffic, and small
    // enough to stay cheap against the ~400 anonymous credits/day budget.
    const url = 'https://opensky-network.org/api/states/all?lamin=45.8&lomin=5.9&lamax=47.8&lomax=10.5'
    const { status, acao, json } = await liveGet(url)
    expect(status).toBe(200)
    // CAPABILITY FINDING, asserted deliberately: unlike every other keyless
    // service here, OpenSky reflects only its OWN origin, so a browser at our
    // origin cannot read this response. That is fine — ctx.data.http() proxies
    // server-side — but it means opensky can never become browser-direct. If
    // this flips, the CORS matrix in docs/browser-direct-connectors.md changes.
    expect(corsAllowed(acao), `OpenSky now allows our origin (${acao}) — it could go browser-direct`).toBe(false)
    const body = json as { time?: number; states?: unknown[][] | null }
    expect(Number.isFinite(body.time)).toBe(true)
    // `time` is unix SECONDS and the feed is live at 10s resolution.
    expect(Math.abs(Math.floor(Date.now() / 1000) - body.time!)).toBeLessThanOrEqual(600)
    const states = body.states ?? []
    expect(Array.isArray(states)).toBe(true)
    // A state vector is a positional array: [icao24, callsign, origin_country,
    // …, longitude(5), latitude(6), …]. Anything else means the shape moved.
    if (states.length) {
      const s = states[0]!
      expect(typeof s[0]).toBe('string') // icao24
      expect(typeof s[2]).toBe('string') // origin_country
    }
  })
})

// ---------------------------------------------------------------------------
// The Public APIs DIRECTORY (`public_apis`) is a different kind of connector:
// the venue is a pointer to ~700 third-party keyless APIs rather than one
// upstream of its own, so "does it work" means "do the APIs it advertises still
// answer". Probing all 700 would be slow and permanently flaky, so a small,
// deliberately boring sample of long-lived, no-auth endpoints is checked — enough
// to catch the directory going stale wholesale, and each entry is asserted to be
// IN the shipped directory so the sample cannot drift away from what we ship.
// (The directory's own shape — https-only, auth-free, category integrity — is
// covered hermetically by test/utils/publicApisDirectory.test.ts.)
// ---------------------------------------------------------------------------
describe.runIf(LIVE)('live: public APIs directory (sampled entries still answer)', () => {
  const directory = lazyShared(() => loadPublicApiDirectory())

  // name: must match a shipped directory entry. url: the real endpoint its docs
  // describe (the directory stores homepages, not endpoints).
  const samples = [
    { name: 'Agify.io', url: 'https://api.agify.io?name=michael', expect: (j: Record<string, unknown>) => expect(typeof j.age).toBe('number') },
    { name: 'Genderize.io', url: 'https://api.genderize.io?name=luc', expect: (j: Record<string, unknown>) => expect(typeof j.gender).toBe('string') },
    {
      name: 'Nationalize.io',
      url: 'https://api.nationalize.io?name=nathaniel',
      expect: (j: Record<string, unknown>) => expect((j.country as unknown[])?.length).toBeGreaterThan(0)
    },
    { name: 'Cat Facts', url: 'https://catfact.ninja/fact', expect: (j: Record<string, unknown>) => expect(String(j.fact ?? '').length).toBeGreaterThan(10) }
  ]

  it.each(samples)('$name is listed in the shipped directory and still answers', NET, async ({ name, url, expect: assertBody }) => {
    const dir = await directory()
    expect(
      dir.apis.some((a) => a.name === name),
      `"${name}" is no longer in public_apis_directory.json — re-point this sample at an entry we actually ship`
    ).toBe(true)
    const { status, json } = await liveGet(url)
    expect(status, `${name} answered HTTP ${status} — the directory advertises a dead API`).toBe(200)
    assertBody(json as Record<string, unknown>)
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
