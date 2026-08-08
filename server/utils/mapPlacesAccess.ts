// Input validation + upstream URL building for the two PLACE-shaped map surfaces
// behind ctx.map: Street View imagery (server/api/maps/streetview.get.ts) and
// geocoding (server/api/maps/geocode.get.ts).
//
// Sibling of ./mapTileAccess, and deliberately the same shape: the upstream host is
// never attacker-chosen (a fixed Google template plus the platform-held key), so
// there is no SSRF boundary here either. What these guard is cost/quota exhaustion —
// both are metered APIs the platform pays for per request — which is why every
// widget-supplied number is bounds-checked against a hard range before it can reach
// upstream, exactly as parseTileCoords does for z/x/y.
//
// The key resolves through mapTileProviderConfig(): one Google Cloud API key can be
// enabled for several APIs at once, so Maps, Street View and Geocoding all read the
// same NUXT_GOOGLE_MAPS_API_KEY the tile proxy already uses — all three APIs must be
// enabled on that key's project. A deployment that has the key but hasn't enabled
// Street View or Geocoding gets a clean upstream refusal, surfaced as a 502 rather
// than a crash.

import { MapTileError } from './mapTileAccess'

/** Largest Street View image we will request. Google's own ceiling for the static
 *  API is 640x640 without a premium plan; asking for more just wastes a metered
 *  call on a rejected request. */
const MAX_STREETVIEW_PX = 640
const MIN_STREETVIEW_PX = 16
const DEFAULT_STREETVIEW_W = 480
const DEFAULT_STREETVIEW_H = 300

/** Longest free-text geocode query we will forward. Well past any real address, and
 *  short enough that a widget cannot use this route as a bulk data channel. */
const MAX_GEOCODE_QUERY = 300

function parseNum(raw: unknown, name: string): number {
  const n = Number(raw)
  if (!Number.isFinite(n)) throw new MapTileError(`'${name}' must be a number`)
  return n
}

/** A lat/lng pair from widget-supplied query params, range-checked. Shared by both
 *  routes so "what counts as a valid coordinate" is defined exactly once. */
export function parseLatLng(query: { lat?: unknown, lng?: unknown }): { lat: number, lng: number } {
  const lat = parseNum(query.lat, 'lat')
  const lng = parseNum(query.lng, 'lng')
  if (lat < -90 || lat > 90) throw new MapTileError("'lat' must be between -90 and 90")
  if (lng < -180 || lng > 180) throw new MapTileError("'lng' must be between -180 and 180")
  return { lat, lng }
}

export interface StreetViewParams {
  lat: number
  lng: number
  /** Compass heading of the camera, 0-360. Omitted means "point at the location". */
  heading?: number
  /** Up/down angle, -90 to 90. */
  pitch: number
  /** Horizontal field of view in degrees, 10-120. Lower = more zoomed in. */
  fov: number
  width: number
  height: number
}

function clampInt(raw: unknown, name: string, min: number, max: number, fallback: number): number {
  if (raw === undefined || raw === '') return fallback
  const n = parseNum(raw, name)
  if (n < min || n > max) throw new MapTileError(`'${name}' must be between ${min} and ${max}`)
  return Math.round(n)
}

/** Validate a widget-requested Street View frame, or throw a user-legible reason.
 *  `heading` stays optional on purpose: omitting it lets Google aim the camera at
 *  the requested location, which is almost always what a widget dropping a pin
 *  actually wants — forcing a default of 0 (due north) would point most panoramas
 *  at a random wall. */
export function parseStreetViewParams(query: Record<string, unknown>): StreetViewParams {
  const { lat, lng } = parseLatLng(query)
  const heading = query.heading === undefined || query.heading === ''
    ? undefined
    : clampInt(query.heading, 'heading', 0, 360, 0)
  return {
    lat,
    lng,
    heading,
    pitch: clampInt(query.pitch, 'pitch', -90, 90, 0),
    fov: clampInt(query.fov, 'fov', 10, 120, 90),
    width: clampInt(query.w, 'w', MIN_STREETVIEW_PX, MAX_STREETVIEW_PX, DEFAULT_STREETVIEW_W),
    height: clampInt(query.h, 'h', MIN_STREETVIEW_PX, MAX_STREETVIEW_PX, DEFAULT_STREETVIEW_H)
  }
}

/** The Street View Static API image URL. Centralized alongside the metadata URL
 *  below so a future provider swap touches one place, same as
 *  buildMapTileUpstreamUrl. */
export function buildStreetViewUrl(p: StreetViewParams, apiKey: string): string {
  const q = new URLSearchParams({
    size: `${p.width}x${p.height}`,
    location: `${p.lat},${p.lng}`,
    pitch: String(p.pitch),
    fov: String(p.fov),
    // Prefer the outdoor panorama: indoor business panoramas are rarely what a
    // widget pinning a coordinate is asking to see.
    source: 'outdoor',
    key: apiKey
  })
  if (p.heading !== undefined) q.set('heading', String(p.heading))
  return `https://maps.googleapis.com/maps/api/streetview?${q.toString()}`
}

/** The metadata endpoint for the same panorama. It is FREE and returns a status
 *  without consuming an imagery quota — which is exactly why ctx.map exposes it:
 *  a widget can ask "is there Street View here?" and render a proper empty state
 *  instead of a grey "no imagery" placeholder image it paid for. */
export function buildStreetViewMetaUrl(lat: number, lng: number, apiKey: string): string {
  const q = new URLSearchParams({ location: `${lat},${lng}`, source: 'outdoor', key: apiKey })
  return `https://maps.googleapis.com/maps/api/streetview/metadata?${q.toString()}`
}

export interface GeocodeQuery {
  /** Forward geocode: free text ("10 Downing Street, London"). */
  q?: string
  /** Reverse geocode: a coordinate to name. */
  lat?: number
  lng?: number
}

/** Either a forward (`q`) or reverse (`lat`/`lng`) geocode request — never both,
 *  never neither. */
export function parseGeocodeQuery(query: { q?: unknown, lat?: unknown, lng?: unknown }): GeocodeQuery {
  const raw = typeof query.q === 'string' ? query.q.trim() : ''
  const hasLatLng = query.lat !== undefined && query.lat !== '' && query.lng !== undefined && query.lng !== ''
  if (raw && hasLatLng) {
    throw new MapTileError("Pass either 'q' (forward) or 'lat'/'lng' (reverse), not both")
  }
  if (raw) {
    if (raw.length > MAX_GEOCODE_QUERY) {
      throw new MapTileError(`'q' must be ${MAX_GEOCODE_QUERY} characters or fewer`)
    }
    return { q: raw }
  }
  if (hasLatLng) return parseLatLng(query)
  throw new MapTileError("A 'q' (forward) or 'lat'/'lng' (reverse) is required")
}

export function buildGeocodeUrl(g: GeocodeQuery, apiKey: string): string {
  const q = new URLSearchParams({ key: apiKey })
  if (g.q) q.set('address', g.q)
  else q.set('latlng', `${g.lat},${g.lng}`)
  return `https://maps.googleapis.com/maps/api/geocode/json?${q.toString()}`
}

export interface GeocodeResult {
  formattedAddress: string
  lat: number
  lng: number
  types: string[]
  placeId: string
  /** Google's own precision claim for the match — 'ROOFTOP' means an exact street
   *  address, 'APPROXIMATE' means it fell back to a region centroid. Passed through
   *  so a widget can tell a precise pin from a country-sized guess instead of
   *  plotting both as if they were the same thing. */
  precision: string
}

interface GoogleGeocodeResponse {
  status?: string
  error_message?: string
  results?: {
    formatted_address?: string
    place_id?: string
    types?: string[]
    geometry?: { location?: { lat?: number, lng?: number }, location_type?: string }
  }[]
}

/**
 * Reduce Google's geocode payload to the handful of fields a widget actually plots.
 *
 * Deliberately NOT a pass-through of the raw response: it is large, deeply nested,
 * and its address_components shape is a stable source of model-written parsing bugs.
 * Handing back a flat, named shape is the difference between a widget that reads
 * `r.lat` and one that reaches into `results[0].geometry.location.lat` and crashes
 * on the empty case.
 *
 * ZERO_RESULTS is NOT an error — it is the ordinary "no such place" answer and comes
 * back as an empty list, the same way openHttpFetch returns a non-2xx status rather
 * than throwing. Only a genuine upstream refusal (a disabled API, a bad key, a quota
 * denial) throws.
 */
export function normalizeGeocodeResponse(payload: unknown): GeocodeResult[] {
  const body = (payload ?? {}) as GoogleGeocodeResponse
  const status = body.status || 'UNKNOWN_ERROR'
  if (status === 'ZERO_RESULTS') return []
  if (status !== 'OK') {
    throw new MapTileError(
      body.error_message ? `The geocoder refused the request: ${body.error_message}` : `The geocoder returned ${status}`,
      502
    )
  }
  const out: GeocodeResult[] = []
  for (const r of body.results ?? []) {
    const lat = r.geometry?.location?.lat
    const lng = r.geometry?.location?.lng
    if (typeof lat !== 'number' || typeof lng !== 'number') continue
    out.push({
      formattedAddress: r.formatted_address || '',
      lat,
      lng,
      types: Array.isArray(r.types) ? r.types : [],
      placeId: r.place_id || '',
      precision: r.geometry?.location_type || 'UNKNOWN'
    })
  }
  return out
}
