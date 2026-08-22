// Open-Meteo — keyless weather API. Service connector for widgets (ctx.data.http), AND a
// bot data source: the hourly series is real, so `fetchHistory` serves it as candles and
// every processor works on it (see lib/openSeries).

import type { Candle, DataParams } from '~/connections/contract'
import { openDataProvider } from './lib/openData'
import { boundedLimit, bucketCandles, flatCandles, getJson, intervalToMs, tail } from './lib/openSeries'

const MAX_CANDLES = 720
/** Open-Meteo's archive window for the free forecast endpoint. */
const MAX_PAST_DAYS = 92

/** The hourly variables a bot may watch. An allow-list, not a passthrough: the value is
 *  interpolated into the query string, and each of these is a scalar per hour (which is
 *  what makes it a series at all). */
export const OPEN_METEO_VARIABLES = [
  'temperature_2m',
  'precipitation',
  'wind_speed_10m',
  'relative_humidity_2m',
  'surface_pressure',
  'cloud_cover'
] as const

export type OpenMeteoVariable = (typeof OPEN_METEO_VARIABLES)[number]

export interface OpenMeteoTarget {
  latitude: number
  longitude: number
  variable: OpenMeteoVariable
}

/**
 * Parse `lat,lon` with an optional `:variable` suffix.
 *
 * Examples: `40.42,-3.70` (temperature), `51.51,-0.13:precipitation`, `35.68,139.69:wind_speed_10m`.
 * Coordinates rather than a place name because Open-Meteo's forecast endpoint takes
 * coordinates and geocoding is a second request the bot runtime should not be making on
 * every tick — templates carry the coordinates already resolved.
 */
export function parseOpenMeteoSymbol(symbol: string): OpenMeteoTarget | null {
  const raw = String(symbol || '').trim()
  const [coords, variable] = raw.split(':')
  const m = String(coords).match(/^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/)
  if (!m) return null
  const latitude = Number(m[1])
  const longitude = Number(m[2])
  if (!(latitude >= -90 && latitude <= 90) || !(longitude >= -180 && longitude <= 180)) return null
  const v = (variable ?? '').trim() as OpenMeteoVariable
  return {
    latitude,
    longitude,
    variable: OPEN_METEO_VARIABLES.includes(v) ? v : 'temperature_2m'
  }
}

interface OpenMeteoResponse {
  hourly?: { time?: string[] } & Record<string, unknown>
}

async function openMeteoHistory(params: DataParams): Promise<Candle[]> {
  const target = parseOpenMeteoSymbol(params.symbol)
  if (!target) {
    throw new Error(
      `Open-Meteo needs "lat,lon" with an optional :variable (got "${params.symbol}") — e.g. 40.42,-3.70 or 51.51,-0.13:precipitation`
    )
  }
  const limit = boundedLimit(params.limit, 72, MAX_CANDLES)
  const bucketMs = intervalToMs(params.interval)
  const hourMs = 3_600_000
  // How many hours of source data the requested candles need. A daily candle is 24 hourly
  // observations, so asking for 30 daily bars means asking for 30 days of hours.
  const hoursNeeded = bucketMs && bucketMs > hourMs ? Math.ceil((limit * bucketMs) / hourMs) : limit
  const pastDays = Math.min(MAX_PAST_DAYS, Math.max(1, Math.ceil(hoursNeeded / 24) + 1))

  const url = 'https://api.open-meteo.com/v1/forecast'
    + `?latitude=${target.latitude}&longitude=${target.longitude}`
    + `&hourly=${target.variable}&past_days=${pastDays}&forecast_days=1&timezone=UTC`
  const json = await getJson<OpenMeteoResponse>(url)
  const times = json.hourly?.time ?? []
  const values = (json.hourly?.[target.variable] as (number | null)[] | undefined) ?? []
  const now = Date.now()
  const points = times
    .map((t, i) => ({ time: Date.parse(`${t}Z`), value: Number(values[i]) }))
    // The forecast half of the response is the FUTURE. A bot comparing "now" against a
    // predicted value would fire on weather that has not happened, so the series stops at
    // the present.
    .filter((p) => Number.isFinite(p.time) && Number.isFinite(p.value) && p.time <= now)
  if (!points.length) throw new Error('Open-Meteo returned no observations for that location')

  // Hourly (or unspecified) → one observation per candle. Coarser → real OHLC, where the
  // high and low are the period's actual max and min. A daily temperature candle whose
  // high is the day's peak is exactly what a threshold bot wants to watch.
  const candles = bucketMs && bucketMs > hourMs ? bucketCandles(points, bucketMs) : flatCandles(points)
  return tail(candles, limit)
}

export const openMeteo = openDataProvider({
  id: 'open_meteo',
  name: 'Open-Meteo',
  description:
    'Free open-source weather API. Chartable and bot-watchable via '
    + 'ctx.data.history({ provider: "open_meteo", symbol: "40.42,-3.70", interval: "1h" }) — symbol is "lat,lon" with an '
    + 'optional ":variable" (temperature_2m default, plus precipitation, wind_speed_10m, relative_humidity_2m, '
    + 'surface_pressure, cloud_cover). At 1d the candle high/low are the day\'s real max/min. '
    + 'Also keyless via ctx.data.http() against https://api.open-meteo.com/v1/forecast?latitude=…&longitude=… '
    + '(geocode a place name first via https://geocoding-api.open-meteo.com/v1/search?name=…). '
    + 'Hourly/daily data comes as parallel arrays; see the reference doc.',
  history: openMeteoHistory,
  spec: {
    symbolFormat: '"lat,lon" with an optional ":variable" suffix (temperature_2m default; also precipitation, wind_speed_10m, relative_humidity_2m, surface_pressure, cloud_cover).',
    symbolExamples: ['40.42,-3.70', '51.51,-0.13:precipitation', '35.68,139.69:wind_speed_10m'],
    intervals: ['1h', '4h', '1d']
  }
})
