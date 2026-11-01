// @vitest-environment node
//
// LIVE verification of the endpoints the WIDGET BUILDER'S REFERENCE DOCS
// recommend — the open-data venue docs (app/assets/connections/docs/<venue>/)
// and public_apis/POPULAR_ENDPOINTS.md. Those docs teach the model exact URLs
// and response shapes; when an upstream drifts, generated widgets ship broken
// with no failing unit test anywhere. This file is the drift alarm: it asserts
// the DOCUMENTED request form returns the DOCUMENTED shape, against the real
// internet.
//
// The first sweep of exactly these checks (2026-08-07) caught four real
// defects before they shipped: World Bank rejecting `mrnev` (it works again;
// the doc now prefers it for "current" values), REST Countries going
// keyed/deprecated (removed from the docs), worldtimeapi dying (replaced by
// timeapi.io), and Jikan's MAL-down 504 mode. Keep this in sync with the docs:
// a check here should exist because a doc names the URL.
//
// Venue liveness/CORS in general is live-openData.test.ts; this file is only
// about what the DOCS promise. Nominatim is deliberately absent (covered there;
// its usage policy is 1 req/s and one polite request per run is enough).
//
// Gated: only runs with NEXOW_LIVE=1 (hermetic CI collects + skips).

import { describe, it, expect } from 'vitest'
import { LIVE, NET, liveGet, skipIfConnectFailure, skipIfTransientServerError } from './liveHelpers'

type Rec = Record<string, unknown>

describe.runIf(LIVE)('live: endpoints the venue reference docs recommend', () => {
  it('open-meteo geocoding: place name -> coordinates (the doc\'s geocode-first flow)', NET, async () => {
    const { status, json } = await liveGet('https://geocoding-api.open-meteo.com/v1/search?name=Madrid&count=1&language=en')
    expect(status).toBe(200)
    const hit = (json as { results?: Rec[] }).results?.[0]
    expect(typeof hit?.latitude).toBe('number')
    expect(typeof hit?.longitude).toBe('number')
    expect(typeof hit?.timezone).toBe('string')
  })

  it('open-meteo forecast: parallel-array hourly/daily blocks, as documented', NET, async () => {
    const url = 'https://api.open-meteo.com/v1/forecast?latitude=40.4&longitude=-3.7'
      + '&current=temperature_2m,weather_code&hourly=temperature_2m&daily=temperature_2m_max&timezone=auto&forecast_days=2'
    const { status, json } = await liveGet(url)
    expect(status).toBe(200)
    const body = json as { current?: Rec; hourly?: { time?: unknown[]; temperature_2m?: unknown[] }; daily?: Rec }
    expect(typeof body.current?.temperature_2m).toBe('number')
    // The load-bearing doc claim: hourly is an OBJECT OF PARALLEL ARRAYS.
    expect(Array.isArray(body.hourly?.time)).toBe(true)
    expect(body.hourly!.time!.length).toBe(body.hourly!.temperature_2m!.length)
  })

  it('open-meteo air quality: pm2_5 series exists (weather doc, air endpoint)', NET, async () => {
    const { status, json } = await liveGet('https://air-quality-api.open-meteo.com/v1/air-quality?latitude=40.4&longitude=-3.7&hourly=pm2_5&timezone=auto')
    expect(status).toBe(200)
    expect(Array.isArray((json as { hourly?: { pm2_5?: unknown[] } }).hourly?.pm2_5)).toBe(true)
  })

  it('world bank: mrv=3 and mrnev=1 both answer rows', { ...NET, timeout: 60_000 }, async () => {
    const { status, json } = await liveGet('https://api.worldbank.org/v2/country/us/indicator/NY.GDP.MKTP.CD?format=json&mrv=3')
    expect(status).toBe(200)
    const rows = (json as [Rec, Rec[]])[1]
    expect(Array.isArray(rows)).toBe(true)
    expect(typeof rows[0]?.date).toBe('string')
    // mrv includes unreported (null) years; at least one of the last 3 must be real.
    expect(rows.some((r) => typeof r.value === 'number')).toBe(true)
    // mrnev skips nulls — the "current GDP" recipe in WORLD_BANK.md.
    const mrnev = await liveGet('https://api.worldbank.org/v2/country/us/indicator/NY.GDP.MKTP.CD?format=json&mrnev=1')
    expect(mrnev.status).toBe(200)
    const latest = (mrnev.json as [Rec, Rec[]])[1]
    expect(Array.isArray(latest)).toBe(true)
    expect(typeof latest[0]?.value).toBe('number')
  })

  it('wikipedia full-text search: rest.php v1 pages carry key + title', NET, async () => {
    const { status, json } = await liveGet('https://en.wikipedia.org/w/rest.php/v1/search/page?q=alan%20turing&limit=3')
    expect(status).toBe(200)
    const page = (json as { pages?: Rec[] }).pages?.[0]
    expect(typeof page?.key).toBe('string')
    expect(typeof page?.title).toBe('string')
  })

  it('wikipedia on this day: events carry year + text', NET, async () => {
    const { status, json } = await liveGet('https://en.wikipedia.org/api/rest_v1/feed/onthisday/events/08/07')
    expect(status).toBe(200)
    const ev = (json as { events?: Rec[] }).events?.[0]
    expect(typeof ev?.year).toBe('number')
    expect(typeof ev?.text).toBe('string')
  })

  it('nager.date: LongWeekend + AvailableCountries answer the documented shapes', NET, async (ctx) => {
    const lw = await liveGet('https://date.nager.at/api/v3/LongWeekend/2026/US')
    skipIfTransientServerError(ctx, 'nager.date LongWeekend', lw.status)
    expect(lw.status).toBe(200)
    expect(typeof (lw.json as Rec[])[0]?.startDate).toBe('string')
    const ac = await liveGet('https://date.nager.at/api/v3/AvailableCountries')
    skipIfTransientServerError(ctx, 'nager.date AvailableCountries', ac.status)
    expect(ac.status).toBe(200)
    expect(typeof (ac.json as Rec[])[0]?.countryCode).toBe('string')
  })

  it('usgs query API: filterable geojson with ms timestamps and lon-first coords', NET, async () => {
    const { status, json } = await liveGet('https://earthquake.usgs.gov/fdsnws/event/1/query?format=geojson&minmagnitude=5&limit=3&orderby=time')
    expect(status).toBe(200)
    const f = (json as { features?: { properties?: Rec; geometry?: { coordinates?: number[] } }[] }).features?.[0]
    // Milliseconds: any quake this decade is > 1e12.
    expect(f?.properties?.time as number).toBeGreaterThan(1e12)
    expect(f?.geometry?.coordinates?.length).toBeGreaterThanOrEqual(3)
  })

  // ── POPULAR_ENDPOINTS.md ──────────────────────────────────────────────────

  it('coingecko: simple price (tolerating the documented shared rate limit)', NET, async () => {
    const { status, json } = await liveGet('https://api.coingecko.com/api/v3/simple/price?ids=bitcoin&vs_currencies=usd')
    expect([200, 429]).toContain(status)
    if (status === 200) expect(typeof (json as { bitcoin?: { usd?: number } }).bitcoin?.usd).toBe('number')
  })

  it('flagcdn: the REST Countries replacement — codes map + flag png', NET, async () => {
    const codes = await liveGet('https://flagcdn.com/en/codes.json')
    expect(codes.status).toBe(200)
    expect((codes.json as Record<string, string>).es).toBe('Spain')
    const png = await fetch('https://flagcdn.com/w320/es.png', { headers: { 'user-agent': 'nexow-live-verification/0.1' } })
    expect(png.status).toBe(200)
    expect(png.headers.get('content-type')).toContain('image/png')
  })

  it('restcountries stays dead-keyless: if this ever succeeds, reinstate it in the doc', NET, async () => {
    const { json } = await liveGet('https://restcountries.com/v3.1/name/spain?fields=name')
    const body = json as { success?: boolean; errors?: unknown }
    // Today: { success: false, errors: [deprecation] }. A plain array again would
    // mean the keyless API returned — update POPULAR_ENDPOINTS.md either way.
    expect(Array.isArray(json) ? 'alive-again' : body.success === false ? 'deprecated' : 'unknown').toBe('deprecated')
  })

  it('timeapi.io: current time by zone (the worldtimeapi replacement)', NET, async () => {
    const { status, json } = await liveGet('https://timeapi.io/api/Time/current/zone?timeZone=Europe/Madrid')
    expect(status).toBe(200)
    const body = json as Rec
    expect(typeof body.dateTime).toBe('string')
    expect(body.timeZone).toBe('Europe/Madrid')
  })

  it('wheretheiss: ISS position with numeric lat/lon/velocity', NET, async () => {
    const { status, json } = await liveGet('https://api.wheretheiss.at/v1/satellites/25544')
    expect(status).toBe(200)
    const body = json as Rec
    expect(typeof body.latitude).toBe('number')
    expect(typeof body.velocity).toBe('number')
  })

  it('tvmaze / openlibrary / artic: media search shapes', NET, async () => {
    const tv = await liveGet('https://api.tvmaze.com/search/shows?q=succession')
    expect(tv.status).toBe(200)
    expect(typeof (tv.json as { show?: Rec }[])[0]?.show?.name).toBe('string')

    const ol = await liveGet('https://openlibrary.org/search.json?q=dune&limit=2')
    expect(ol.status).toBe(200)
    expect(typeof (ol.json as { docs?: Rec[] }).docs?.[0]?.title).toBe('string')

    const art = await liveGet('https://api.artic.edu/api/v1/artworks/search?q=monet&fields=id,title,image_id&limit=2')
    expect(art.status).toBe(200)
    expect(typeof (art.json as { data?: Rec[] }).data?.[0]?.title).toBe('string')
  })

  it('mealdb + cocktaildb: meals/drinks arrays (null on no match is the contract)', NET, async () => {
    const meal = await liveGet('https://www.themealdb.com/api/json/v1/1/search.php?s=paella')
    expect(meal.status).toBe(200)
    expect('meals' in (meal.json as Rec)).toBe(true)
    const drink = await liveGet('https://www.thecocktaildb.com/api/json/v1/1/random.php')
    expect(drink.status).toBe(200)
    expect(Array.isArray((drink.json as { drinks?: unknown }).drinks)).toBe(true)
  })

  it('pokeapi: one pokemon with stats', NET, async () => {
    const { status, json } = await liveGet('https://pokeapi.co/api/v2/pokemon/pikachu')
    expect(status).toBe(200)
    expect((json as Rec).name).toBe('pikachu')
    expect(Array.isArray((json as { stats?: unknown }).stats)).toBe(true)
  })

  it('jikan: top anime OR the documented MAL-down 504 with a JSON message', NET, async (ctx) => {
    let status: number
    let json: unknown
    try {
      ;({ status, json } = await liveGet('https://api.jikan.moe/v4/top/anime?limit=2'))
    } catch (err) {
      // Jikan's host has been ETIMEDOUT / ENETUNREACH from GitHub runners for weeks —
      // that is a path problem (or the whole host down), not a doc/URL drift.
      skipIfConnectFailure(ctx, 'Jikan', err)
      throw err
    }
    expect([200, 429, 504]).toContain(status)
    if (status === 200) expect(typeof (json as { data?: Rec[] }).data?.[0]?.title).toBe('string')
    if (status === 504) expect(typeof (json as Rec).message).toBe('string') // the doc's caveat shape
  })

  it('dogceo + catfact + adviceslip: tiny fun shapes', NET, async () => {
    const dog = await liveGet('https://dog.ceo/api/breeds/image/random')
    expect(dog.status).toBe(200)
    expect((dog.json as Rec).status).toBe('success')
    const cat = await liveGet('https://catfact.ninja/fact')
    expect(cat.status).toBe(200)
    expect(typeof (cat.json as Rec).fact).toBe('string')
    const advice = await liveGet('https://api.adviceslip.com/advice')
    expect(advice.status).toBe(200)
    expect(typeof (advice.json as { slip?: Rec }).slip?.advice).toBe('string')
  })

  it('github public repo card (tolerating the shared-IP 403 the doc warns about)', NET, async () => {
    const { status, json } = await liveGet('https://api.github.com/repos/vuejs/core')
    expect([200, 403]).toContain(status)
    if (status === 200) expect(typeof (json as Rec).stargazers_count).toBe('number')
  })

  it('randomuser + jsonplaceholder: test-data shapes', NET, async () => {
    const ru = await liveGet('https://randomuser.me/api/?results=1')
    expect(ru.status).toBe(200)
    expect(typeof (ru.json as { results?: { name?: Rec }[] }).results?.[0]?.name?.first).toBe('string')
    const jp = await liveGet('https://jsonplaceholder.typicode.com/todos?_limit=2')
    expect(jp.status).toBe(200)
    expect(typeof (jp.json as Rec[])[0]?.title).toBe('string')
  })
})
