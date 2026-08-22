// USGS Earthquake — keyless GeoJSON feeds. Service connector for widgets (ctx.data.http),
// AND a bot data source.
//
// The candle mapping here is the most interesting of the open-data set, because the source
// is an EVENT feed rather than a series: each earthquake is one observation, and they do
// not arrive on a schedule. Bucketing them by interval gives candles where `high` is the
// largest magnitude in the period and `volume` is the NUMBER of quakes — so `threshold` on
// high means "something big happened" and `volume-spike` means "a swarm", which is the
// question seismologists actually ask of this feed. See lib/openSeries.

import type { Candle, DataParams } from '~/connections/contract'
import { openDataProvider } from './lib/openData'
import { boundedLimit, bucketCandles, getJson, intervalToMs, tail } from './lib/openSeries'

const MAX_CANDLES = 500
/** USGS caps a query's result set; asking for more just gets a 400. */
const MAX_EVENTS = 2000

export interface QuakeQuery {
  minMagnitude: number
  /** Optional circle filter, in kilometres around a point. */
  latitude?: number
  longitude?: number
  radiusKm?: number
}

/**
 * Parse the symbol into a USGS query.
 *
 * Forms: `all` / `M4.5` (worldwide, that magnitude and up) and `M2.5@34.05,-118.24,300`
 * (the same within 300km of a point). Magnitude-first because it is the filter that decides
 * whether a feed is a trickle or a firehose — worldwide M2.5+ is thousands of events a week.
 */
export function parseQuakeSymbol(symbol: string): QuakeQuery | null {
  const s = String(symbol || '').trim()
  if (!s || s.toLowerCase() === 'all') return { minMagnitude: 4.5 }
  const m = s.match(/^M?(\d+(?:\.\d+)?)(?:@\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*(?:,\s*(\d+(?:\.\d+)?))?)?$/i)
  if (!m) return null
  const minMagnitude = Number(m[1])
  if (!Number.isFinite(minMagnitude)) return null
  if (m[2] === undefined) return { minMagnitude }
  const latitude = Number(m[2])
  const longitude = Number(m[3])
  if (!(latitude >= -90 && latitude <= 90) || !(longitude >= -180 && longitude <= 180)) return null
  return { minMagnitude, latitude, longitude, radiusKm: m[4] === undefined ? 500 : Number(m[4]) }
}

interface QuakeFeed {
  features?: { properties?: { mag?: number | null; time?: number | null } }[]
}

async function usgsHistory(params: DataParams): Promise<Candle[]> {
  const q = parseQuakeSymbol(params.symbol)
  if (!q) {
    throw new Error(
      `USGS needs a magnitude filter like M4.5, or M2.5@34.05,-118.24,300 for a region (got "${params.symbol}")`
    )
  }
  const limit = boundedLimit(params.limit, 72, MAX_CANDLES)
  const bucketMs = intervalToMs(params.interval) ?? 3_600_000
  const startTime = new Date(Date.now() - limit * bucketMs).toISOString()

  const url = 'https://earthquake.usgs.gov/fdsnws/event/1/query?format=geojson&orderby=time'
    + `&starttime=${encodeURIComponent(startTime)}`
    + `&minmagnitude=${q.minMagnitude}`
    + `&limit=${MAX_EVENTS}`
    + (q.latitude !== undefined
      ? `&latitude=${q.latitude}&longitude=${q.longitude}&maxradiuskm=${q.radiusKm}`
      : '')
  const json = await getJson<QuakeFeed>(url, 9_000)
  const points = (json.features ?? [])
    .map((f) => ({ time: Number(f.properties?.time), value: Number(f.properties?.mag) }))
    .filter((p) => Number.isFinite(p.time) && Number.isFinite(p.value))

  // No quakes is a legitimate answer here, not a failure — a quiet week under a strict
  // magnitude filter is exactly what most of these bots are waiting to STOP being true.
  // An empty array lets the processor record "nothing yet" instead of failing the run and
  // walking the bot toward auto-pause.
  if (!points.length) return []
  return tail(bucketCandles(points, bucketMs), limit)
}

export const usgsEarthquake = openDataProvider({
  id: 'usgs_earthquake',
  name: 'USGS Earthquake',
  description:
    'USGS Earthquake Hazards feeds. Chartable and bot-watchable via '
    + 'ctx.data.history({ provider: "usgs_earthquake", symbol: "M4.5", interval: "1h" }) — symbol is a magnitude floor '
    + '(M4.5) optionally with a region (M2.5@34.05,-118.24,300 = within 300km of that point). Each candle buckets the '
    + 'quakes in that period: HIGH is the largest magnitude, CLOSE the most recent, VOLUME the number of quakes. '
    + 'Also keyless via ctx.data.http() against https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/<severity>_<window>.geojson '
    + '(e.g. 4.5_day, all_hour) or the filterable https://earthquake.usgs.gov/fdsnws/event/1/query?format=geojson. '
    + 'Times are unix milliseconds; coordinates are [lon, lat, depth].',
  history: usgsHistory,
  spec: {
    symbolFormat: 'Magnitude floor "M4.5", optionally scoped to a circle as "M2.5@lat,lon,radiusKm". Candles bucket events: high = biggest magnitude, volume = number of quakes.',
    symbolExamples: ['M4.5', 'M5.5', 'M2.5@34.05,-118.24,300'],
    intervals: ['1h', '4h', '1d']
  }
})
