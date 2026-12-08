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
import {
  LIVE,
  NET,
  UA,
  corsAllowed,
  lazyShared,
  liveGet,
  skipIfConnectFailure,
  skipIfTransientServerError
} from './liveHelpers'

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

  it('nasa: APOD answers with DEMO_KEY — the exact validate ping (CORS)', NET, async (ctx) => {
    // Same URL nasa.ts builds at connect time (DEMO_KEY: ~30 req/h/IP — this
    // suite sends exactly one).
    const url = 'https://api.nasa.gov/planetary/apod?api_key=DEMO_KEY'
    const { status, acao, json } = await liveGet(url)
    // api.nasa.gov has answered bare 500 "Internal Service Error" for days at a
    // stretch; that is their outage, not a wrong ping URL in nasa.ts.
    skipIfTransientServerError(ctx, 'NASA APOD', status)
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

  it('wikidata: a SPARQL geo query returns bindings with WKT coordinates (CORS *)', NET, async () => {
    // The shape the WIKIDATA.md cookbook is built on, and the one that makes
    // "map every X" answerable at all. Deliberately narrow (LIMIT 5) so the test
    // is fast and does not lean on the service's 60s query budget.
    const sparql = `SELECT ?item ?coord WHERE {
      ?item wdt:P31/wdt:P279* wd:Q2223653 .
      ?item wdt:P625 ?coord .
    } LIMIT 5`
    const url = `https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(sparql)}`
    const { status, acao, json } = await liveGet(url)
    expect(status).toBe(200)
    expect(corsAllowed(acao), `wikidata ACAO was ${acao}`).toBe(true)
    const bindings = (json as { results?: { bindings?: { coord?: { value?: string } }[] } }).results?.bindings ?? []
    expect(bindings.length).toBeGreaterThan(0)
    // Coordinates arrive as "Point(lng lat)" WKT — LONGITUDE FIRST. If this ever
    // changes shape, every map built from the cookbook silently mis-plots.
    expect(bindings[0]!.coord?.value).toMatch(/^Point\(-?[\d.]+ -?[\d.]+\)$/)
  })

  it('wikidata: accepts the SPARQL query as a raw POST body', NET, async () => {
    // The path ctx.data.http({ method: 'POST', body: <the SPARQL> }) exists for — a
    // real query does not survive a URL. The body must go up VERBATIM: JSON-encoding
    // it would quote and escape the query into something the endpoint rejects, which
    // is exactly what openHttpFetch's string-passthrough guarantees.
    const sparql = 'SELECT ?item WHERE { ?item wdt:P31 wd:Q3918 } LIMIT 3'
    const res = await fetch('https://query.wikidata.org/sparql', {
      method: 'POST',
      headers: {
        'content-type': 'application/sparql-query',
        accept: 'application/sparql-results+json',
        'user-agent': UA
      },
      body: sparql
    })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { results?: { bindings?: unknown[] } }
    expect(body.results?.bindings?.length).toBeGreaterThan(0)
  })

  it('gdelt: an artgeo query returns a mappable FeatureCollection', NET, async (ctx) => {
    // NOTE (report, 2026-08-08): GDELT rate-limits HARD — one request per 5 seconds
    // per IP, and it 429s a shared egress IP persistently regardless of backoff (a
    // 30s wait and a browser UA both still 429'd from this machine). The 429 body is
    // GDELT's own notice, so it does prove the endpoint and query shape are live; it
    // just cannot prove the payload from here. A 429 is therefore an ACCEPTED
    // outcome, asserted explicitly rather than skipped, so a genuine 404/5xx (the
    // endpoint moving) still fails. This is also why the venue brief and GDELT.md
    // both tell widgets to pass a long cacheSeconds and never poll.
    // Connect timeouts from GitHub runners are the same class as Jikan's: a path
    // problem, not a wrong artgeo query shape.
    const url = 'https://api.gdeltproject.org/api/v2/doc/doc?query=' + encodeURIComponent('earthquake')
      + '&mode=artgeo&format=geojson&timespan=7d&maxrecords=20'
    let status: number
    let json: unknown
    try {
      ;({ status, json } = await liveGet(url))
    } catch (err) {
      skipIfConnectFailure(ctx, 'GDELT', err)
      throw err
    }
    expect([200, 429], `gdelt returned ${status}`).toContain(status)
    if (status !== 200) {
      expect(String(json)).toMatch(/limit requests/i)
      return
    }
    const fc = json as { type?: string; features?: { geometry?: { coordinates?: number[] } }[] }
    expect(fc.type).toBe('FeatureCollection')
    expect(Array.isArray(fc.features)).toBe(true)
    if (fc.features?.length) {
      // GeoJSON is [lng, lat] — L.geoJSON handles it, hand-reading does not.
      const [lng, lat] = fc.features[0]!.geometry?.coordinates ?? []
      expect(Math.abs(lng!)).toBeLessThanOrEqual(180)
      expect(Math.abs(lat!)).toBeLessThanOrEqual(90)
    }
  })

  it('overpass: a bounded POST query returns elements with centers', NET, async () => {
    // `out center` (not `out geom`) is the whole reason a bounded Overpass query
    // fits under the response cap — assert the shape the doc tells widgets to expect.
    const ql = '[out:json][timeout:25];node["amenity"="hospital"](40.40,-3.72,40.44,-3.68);out center 5;'
    const res = await fetch('https://overpass-api.de/api/interpreter', {
      method: 'POST',
      headers: { 'content-type': 'text/plain', 'user-agent': 'nexow-live-verification/0.1' },
      body: ql
    })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { elements?: { lat?: number; lon?: number; tags?: Record<string, string> }[] }
    expect(Array.isArray(body.elements)).toBe(true)
    if (body.elements?.length) {
      const el = body.elements[0]!
      expect(Number.isFinite(el.lat)).toBe(true)
      expect(Number.isFinite(el.lon)).toBe(true)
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

  // CoinGecko and DefiLlama are keyless venueGet services (services proxy,
  // server/utils/serviceRest.ts): these hit the exact hosts and paths the
  // adapters' validate pings use.
  it('coingecko: keyless ping and a BTC spot price', NET, async () => {
    const ping = await liveGet('https://api.coingecko.com/api/v3/ping', { origin: false })
    expect(ping.status).toBe(200)
    const { status, json } = await liveGet('https://api.coingecko.com/api/v3/simple/price?ids=bitcoin&vs_currencies=usd', { origin: false })
    expect(status).toBe(200)
    expect((json as { bitcoin?: { usd?: number } }).bitcoin?.usd).toBeGreaterThan(0)
  })

  it('defillama: chains TVL and the coins host behind the /coins prefix', NET, async () => {
    const chains = await liveGet('https://api.llama.fi/v2/chains', { origin: false })
    expect(chains.status).toBe(200)
    expect(Array.isArray(chains.json) && (chains.json as unknown[]).length).toBeGreaterThan(10)
    const { status, json } = await liveGet('https://coins.llama.fi/prices/current/coingecko:bitcoin', { origin: false })
    expect(status).toBe(200)
    const btc = (json as { coins?: Record<string, { price?: number; symbol?: string }> }).coins?.['coingecko:bitcoin']
    expect(btc?.symbol).toBe('BTC')
    expect(btc?.price).toBeGreaterThan(0)
  })

  it('tradingview: the documented widget page answers and may be framed', NET, async () => {
    const { tradingViewWidgetUrl } = await import('~/connections/providers/financeExtras')
    const url = tradingViewWidgetUrl('advanced-chart', { symbol: 'NASDAQ:AAPL', interval: 'D' })
    const res = await fetch(url)
    expect(res.status).toBe(200)
    // ctx.embed.web mounts it in an iframe: neither header may forbid that.
    expect(res.headers.get('x-frame-options')).toBeNull()
    expect(res.headers.get('content-security-policy') ?? '').not.toMatch(/frame-ancestors/i)
    expect(await res.text()).toMatch(/tradingview/i)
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

// The news outlets (app/connections/providers/news.ts) — the venue ids are spelled out
// so keylessCoverage sees each one: bbc, al_jazeera, deutsche_welle, france24, nytimes,
// financial_times, scmp, el_pais, le_monde, times_of_india, folha, g1, clarin,
// la_nacion, reforma, el_tiempo, punch, premium_times, africanews.
//
// Fetched with the open-HTTP proxy's OWN user agent (what production sends), and held
// to a freshness bar: a feed that still answers 200 but stopped updating — CNN's froze
// in 2023, NHK's in 2026 — is exactly the quiet death this suite exists to catch.
describe.runIf(LIVE)('live: news outlets (official RSS feeds)', () => {
  const PROXY_UA = 'nexow-widget-proxy/1.0 (+https://nexow.ai)'
  const MAX_AGE_DAYS = 7

  it('lists every outlet in the comment above', async () => {
    const { NEWS_OUTLETS } = await import('~/connections/providers/news')
    expect(NEWS_OUTLETS.map((o) => o.id)).toEqual([
      'bbc', 'al_jazeera', 'deutsche_welle', 'france24', 'nytimes', 'financial_times', 'scmp',
      'el_pais', 'le_monde', 'times_of_india', 'folha', 'g1', 'clarin', 'la_nacion', 'reforma',
      'el_tiempo', 'punch', 'premium_times', 'africanews', 'reuters', 'ap_news', 'afp', 'cnn', 'nhk',
      'emol', 'news24', 'mail_guardian', 'daily_nation', 'al_ahram'
    ])
  })

  it('every feed answers with recent items', { timeout: 120_000 }, async (ctx) => {
    const { NEWS_OUTLETS } = await import('~/connections/providers/news')
    const feeds = NEWS_OUTLETS.flatMap((o) => o.feeds.map((f) => ({ id: o.id, ...f })))
    const results = await Promise.allSettled(
      feeds.map(async (f) => {
        const res = await fetch(f.url, { headers: { 'user-agent': PROXY_UA }, redirect: 'manual' })
        const text = await res.text()
        const items = text.match(/<(item|entry)[\s>]/g)?.length ?? 0
        const dates = [...text.matchAll(/<(?:pubDate|dc:date|updated|published)>([^<]+)</g)]
          .map((m) => Date.parse(m[1]!.trim()))
          .filter((t) => Number.isFinite(t))
        const newest = dates.length ? Math.max(...dates) : NaN
        return { ...f, status: res.status, items, ageDays: (Date.now() - newest) / 86_400_000 }
      })
    )
    const problems: string[] = []
    let reached = 0
    for (const [i, r] of results.entries()) {
      const f = feeds[i]!
      if (r.status === 'rejected') {
        problems.push(`${f.id} ${f.url}: ${String(r.reason)}`)
        continue
      }
      reached++
      const v = r.value
      if (v.status !== 200) problems.push(`${f.id} ${f.url}: HTTP ${v.status} (the proxy follows no redirect here either)`)
      else if (v.items === 0) problems.push(`${f.id} ${f.url}: no <item>/<entry>`)
      else if (!(v.ageDays <= MAX_AGE_DAYS)) problems.push(`${f.id} ${f.url}: newest item ${v.ageDays.toFixed(1)} days old`)
    }
    // A runner with no outbound network at all is not a feed failure.
    ctx.skip(reached === 0, 'no feed reachable from this runner')
    expect(problems, problems.join('\n')).toEqual([])
  })
})
