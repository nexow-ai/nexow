// Key resolution + input validation for the map tile proxy behind ctx.map (see
// server/api/maps/tile.get.ts). Mirrors remoteBrowserConfig() in ./webEmbedAccess:
// runtimeConfig first, then the request-scoped env fallback for Workers, where
// secrets arrive as a binding and process.env is empty.
//
// Unlike every OTHER proxy in this codebase (openHttp/openImage/openStream), the
// upstream host here is NEVER attacker-chosen — it's a fixed provider template plus
// this platform-held key. So there is no SSRF boundary to enforce; the risk this
// module guards against is cost/quota exhaustion (a metered vendor API the platform
// pays for per request), which is why z/x/y/style are all validated against a hard
// allow-list before ever reaching the upstream URL.
//
// Upstream: Google Maps Platform's Map Tiles API (2D tiles) — the officially
// supported, ToS-compliant way to pull a raster XYZ tile pyramid from Google,
// unlike scraping the unofficial mt0.google.com tile server. Unlike MapTiler's
// stateless `?key=` tile requests, Google's tiles sit behind a session: you POST
// map options (mapType + optional style JSON) to /v1/createSession once, then every
// tile request for that session carries the returned token. See resolveMapSession.

import type { H3Event } from 'h3'
import { readEventEnv } from './runtimeEnv'

export class MapTileError extends Error {
  constructor(message: string, readonly statusCode = 400) {
    super(message)
    this.name = 'MapTileError'
  }
}

/** Styles a widget may request. Never pass a widget-supplied style straight through
 *  — validated here so an unknown/malformed value can't reach the provider. This is
 *  the family id a widget picks (theme-independent) — DARK_STYLE_VARIANT below maps
 *  it to the actual light/dark upstream id; a widget/the sandbox never sees or
 *  requests a `-dark` id directly. */
/** Earth basemaps, served by Google's Map Tiles API behind the platform key. */
export const GOOGLE_MAP_STYLES = new Set([
  'streets-v2',
  'satellite',
  // Satellite imagery WITH the road/label layer drawn over it. Distinct from
  // 'satellite' in the only way that matters at high zoom: bare imagery has no
  // street names, so "show me the actual street" is unanswerable without this.
  'hybrid',
  'topo-v2',
  'dataviz',
  // Roadmap with Google's live traffic layer.
  'traffic'
])

/**
 * Non-Earth basemaps, served by NASA Trek's public WMTS endpoints.
 *
 * These differ from the Google styles in four ways that all have to be handled, and
 * every one of them is a silent wrong-picture bug if it isn't:
 *
 *  1. KEYLESS. No session, no platform key, no billing — so they work on a deployment
 *     that has no Google key at all, and the route must not 503 them for a missing one.
 *  2. `{z}/{y}/{x}` — WMTS orders TileRow BEFORE TileCol, the opposite of XYZ. Verified
 *     against the live service: at z3, /3/7/15 is 200 and /3/15/7 is 404.
 *  3. EPSG:4326 (equirectangular), NOT Web Mercator. The grid is 2 columns x 1 row at
 *     level 0, so it is 2^(z+1) x 2^z — twice as wide as the Mercator grid the Google
 *     styles use. A widget must also give Leaflet `crs: L.CRS.EPSG4326`, or the map
 *     renders with the wrong geometry while still looking plausible.
 *  4. Shallow zoom ceilings — these are global mosaics at fixed resolution, not
 *     Google's street-level pyramid. Verified: Moon 404s past z8, Mars past z7.
 */
interface CelestialStyle {
  /** Upstream template; {z}/{y}/{x} substituted server-side. */
  base: string
  maxZoom: number
  attribution: string
}

export const CELESTIAL_MAP_STYLES: Record<string, CelestialStyle> = {
  moon: {
    base: 'https://trek.nasa.gov/tiles/Moon/EQ/LRO_WAC_Mosaic_Global_303ppd_v02/1.0.0/default/default028mm',
    maxZoom: 8,
    attribution: 'NASA/GSFC/ASU — LRO WAC global mosaic'
  },
  mars: {
    base: 'https://trek.nasa.gov/tiles/Mars/EQ/Mars_Viking_MDIM21_ClrMosaic_global_232m/1.0.0/default/default028mm',
    maxZoom: 7,
    attribution: 'NASA/JPL/USGS — Viking MDIM 2.1 colour mosaic'
  }
}

/**
 * NASA GIBS — global Earth-observation imagery, keyless, with a DATE dimension.
 *
 * The reason these are worth their own table rather than folding into
 * CELESTIAL_MAP_STYLES: GIBS is the only source here where the same tile means
 * something different on different days, which is what makes "show me Earth the week
 * that happened" possible at all. Coverage runs from 2000 to the present.
 *
 * Shares the Trek quirks (EPSG:4326, `{z}/{y}/{x}` row-before-column) and adds three
 * of its own, all read from its WMTS GetCapabilities rather than assumed:
 *   - 512px tiles, not 256. A widget must pass `tileSize: 512` to Leaflet.
 *   - The matrix is NOT a clean power-of-two pyramid at the top: it goes 2x1, 3x2,
 *     5x3, 10x5, then doubles. Deriving bounds with 2^z silently 400s real tiles at
 *     low zoom and accepts impossible ones — hence GIBS_MATRIX below, verified.
 *   - Depth depends on the TileMatrixSet: 250m has 9 levels, 500m 8, 1km 7, 2km 6.
 */
interface GibsStyle {
  layer: string
  matrixSet: '250m' | '500m' | '1km' | '2km'
  ext: 'jpg' | 'png'
  attribution: string
  /** Absent when the layer has no time dimension (a static basemap). */
  defaultDate?: string
}

/** [width, height] per zoom level, from GetCapabilities. Index = zoom. */
const GIBS_MATRIX: [number, number][] = [
  [2, 1], [3, 2], [5, 3], [10, 5], [20, 10], [40, 20], [80, 40], [160, 80], [320, 160]
]

const GIBS_LEVELS: Record<GibsStyle['matrixSet'], number> = { '250m': 9, '500m': 8, '1km': 7, '2km': 6 }

const NASA_ATTRIB = 'NASA EOSDIS GIBS/Worldview'

export const GIBS_MAP_STYLES: Record<string, GibsStyle> = {
  // Daily true-colour imagery of the whole planet, 2000-02-24 to present.
  earth: {
    layer: 'MODIS_Terra_CorrectedReflectance_TrueColor',
    matrixSet: '250m',
    ext: 'jpg',
    attribution: `MODIS Terra corrected reflectance — ${NASA_ATTRIB}`,
    defaultDate: 'yesterday'
  },
  // Night lights. Published as a single annual composite, so the date is fixed.
  'earth-night': {
    layer: 'VIIRS_Black_Marble',
    matrixSet: '500m',
    ext: 'png',
    attribution: `VIIRS Black Marble — ${NASA_ATTRIB}`,
    defaultDate: '2012-01-01'
  },
  // Sea surface temperature, daily.
  'earth-sst': {
    layer: 'GHRSST_L4_MUR_Sea_Surface_Temperature',
    matrixSet: '1km',
    ext: 'png',
    attribution: `GHRSST L4 MUR SST — ${NASA_ATTRIB}`,
    defaultDate: 'yesterday'
  },
  // Cloud-free shaded relief + bathymetry. No time dimension at all.
  bluemarble: {
    layer: 'BlueMarble_ShadedRelief_Bathymetry',
    matrixSet: '500m',
    ext: 'jpg',
    attribution: `Blue Marble shaded relief — ${NASA_ATTRIB}`
  }
}

export function isGibsStyle(style: string): boolean {
  return Object.hasOwn(GIBS_MAP_STYLES, style)
}

/** True for any style served by a keyless upstream rather than Google — which decides
 *  whether the platform key is required at all. */
export function isKeylessStyle(style: string): boolean {
  return isCelestialStyle(style) || isGibsStyle(style)
}

export const ALLOWED_MAP_STYLES = new Set([
  ...GOOGLE_MAP_STYLES,
  ...Object.keys(CELESTIAL_MAP_STYLES),
  ...Object.keys(GIBS_MAP_STYLES)
])

/** True when this style is a NASA Trek body rather than a Google Earth basemap —
 *  which decides key requirement, grid shape, axis order and upstream URL. */
export function isCelestialStyle(style: string): boolean {
  return Object.hasOwn(CELESTIAL_MAP_STYLES, style)
}

/** The highest zoom a widget may request on an EARTH basemap. Google's 2D tiles go
 *  deeper than the 19 this used to cap at, and 19 is roughly "city block" — one or two
 *  levels short of reading a street. Beyond available imagery Google answers 404, which
 *  tile.get.ts already passes through as a normal condition rather than an error, so the
 *  ceiling only needs to bound the tile grid, not guess at coverage. */
export const MAX_TILE_ZOOM = 22

/** The zoom ceiling for a given style. Celestial mosaics are global imagery at a fixed
 *  resolution, so theirs are far shallower and are a hard 404 past the limit. */
export function maxZoomForStyle(style: string): number {
  const gibs = GIBS_MAP_STYLES[style]
  if (gibs) return GIBS_LEVELS[gibs.matrixSet] - 1
  return CELESTIAL_MAP_STYLES[style]?.maxZoom ?? MAX_TILE_ZOOM
}

/** The licensing attribution a widget must display for a style. */
export function attributionForStyle(style: string): string {
  return CELESTIAL_MAP_STYLES[style]?.attribution ?? GIBS_MAP_STYLES[style]?.attribution ?? '© Google'
}

/** The tile grid at a zoom level for a style, as [columns, rows]. Three different
 *  shapes live here and confusing them is a silent wrong-map bug:
 *   - Google/Web Mercator: square, 2^z x 2^z
 *   - NASA Trek/EPSG:4326: 2^(z+1) x 2^z
 *   - NASA GIBS: an irregular table for the first levels, then doubling. */
export function tileGridFor(style: string, z: number): [number, number] {
  if (isGibsStyle(style)) {
    const dims = GIBS_MATRIX[z]
    // Past the table there is no grid at all — the caller has already range-checked z
    // against maxZoomForStyle, so this is belt-and-braces.
    return dims ?? [0, 0]
  }
  if (isCelestialStyle(style)) return [2 ** (z + 1), 2 ** z]
  return [2 ** z, 2 ** z]
}

/** A widget-supplied imagery date, or '' when the style has no time dimension.
 *  Format-checked only — GIBS answers its own "no data for that day", and hard-coding
 *  a valid range here would go stale as coverage extends. */
export function parseTileDate(style: string, raw: unknown): string {
  const gibs = GIBS_MAP_STYLES[style]
  if (!gibs?.defaultDate) return ''
  if (raw === undefined || raw === '') {
    // 'yesterday' rather than today: GIBS publishes a day's imagery after that day
    // has finished somewhere on Earth, so "today" is routinely still empty.
    return gibs.defaultDate === 'yesterday'
      ? new Date(Date.now() - 86_400_000).toISOString().slice(0, 10)
      : gibs.defaultDate
  }
  const date = String(raw)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new MapTileError("'date' must be an ISO date, e.g. 2026-08-01")
  }
  return date
}

/** The NASA GIBS tile URL. Same row-before-column ordering as Trek, plus the date
 *  segment — which is simply absent for a layer with no time dimension. */
export function buildGibsTileUrl(coords: TileCoords): string {
  const s = GIBS_MAP_STYLES[coords.style]
  if (!s) throw new MapTileError(`'${coords.style}' is not a NASA GIBS map style`)
  const datePart = coords.date ? `/${coords.date}` : ''
  return `https://gibs.earthdata.nasa.gov/wmts/epsg4326/best/${s.layer}/default${datePart}/${s.matrixSet}/${coords.z}/${coords.y}/${coords.x}.${s.ext}`
}

/** Retina/high-DPI scale factors a widget may request (1 = ordinary 256px tiles). */
export const ALLOWED_TILE_SCALES = new Set([1, 2])

/** The dark-mode counterpart for each style family that has one — not every family
 *  does: raster imagery like `satellite` has no light/dark skin, so it's simply
 *  absent here and resolveUpstreamStyle falls back to the base id. Server-side
 *  only: the widget and the sandbox glue never learn these ids, they just pass
 *  `dark` through. */
export const DARK_STYLE_VARIANT: Partial<Record<string, string>> = {
  'streets-v2': 'streets-v2-dark',
  'topo-v2': 'topo-v2-dark',
  dataviz: 'dataviz-dark',
  traffic: 'traffic-dark'
  // 'hybrid' is absent for the same reason 'satellite' is: it is imagery underneath,
  // and Google only honors custom `styles` on roadmap. Its overlay inherits the
  // default light label styling either way.
}

/** The actual upstream style id to request — the base family in light mode, its
 *  dark counterpart in dark mode when one exists. Centralized so the edge cache
 *  key (the full request URL, including `dark`) and the upstream session can never
 *  disagree about which variant was served. */
export function resolveUpstreamStyle(style: string, dark: boolean): string {
  return (dark && DARK_STYLE_VARIANT[style]) || style
}

export interface MapTileProviderConfig {
  apiKey: string
  defaultStyle: string
}

/** The map-tile provider config for this request: the deployment's platform-held
 *  Google Maps API key only — unlike remoteBrowserConfig, there is no caller-supplied
 *  override, since a widget author choosing "bring your own map key" would just be
 *  BYOK'ing a vendor account we could equally support via a Connection, and this
 *  route exists specifically for the case where the platform pays.
 *
 *  ONE key, under one name (plus its unprefixed Workers-binding spelling). A generic
 *  `GOOGLE_API_KEY` fallback used to sit at the end of this chain, on the theory that
 *  one Google Cloud key can serve several APIs. In practice it made maps HARDER to
 *  diagnose, not easier: the two keys belonged to different Cloud projects with
 *  different APIs enabled, so "which key is actually being used, and is IT the one I
 *  just configured?" had no answer you could read off the config — and the only
 *  in-app symptom of picking the wrong one is a blank map. A key that is not
 *  specifically the maps key should not silently become the maps key. */
export function mapTileProviderConfig(event: H3Event): MapTileProviderConfig {
  const runtime = useRuntimeConfig(event)
  return {
    apiKey:
      runtime.googleMapsApiKey ||
      readEventEnv(event, 'GOOGLE_MAPS_API_KEY') ||
      '',
    defaultStyle: runtime.mapDefaultStyle || 'streets-v2'
  }
}

export interface TileCoords {
  z: number
  x: number
  y: number
  style: string
  dark: boolean
  /** 1 = ordinary tiles, 2 = retina/high-DPI. Part of the session identity, not just
   *  a render hint — see resolveMapSession. */
  scale: number
  /** ISO imagery date for a time-dimensioned GIBS layer; '' for every other style. */
  date: string
}

function parseTileInt(raw: unknown, name: string): number {
  const n = Number(raw)
  if (!Number.isInteger(n)) throw new MapTileError(`'${name}' must be an integer`)
  return n
}

/** Validate a widget-requested tile coordinate + style, or throw a user-legible
 *  reason. z is capped at MAX_TILE_ZOOM; x/y must fall within the tile grid for that
 *  zoom, which also catches the negative/huge values a malformed widget (or a
 *  scripted abuse attempt) might send. */
export function parseTileCoords(query: { z?: unknown, x?: unknown, y?: unknown, style?: unknown, dark?: unknown, scale?: unknown, date?: unknown }): TileCoords {
  // Style first: it decides the zoom ceiling AND the grid shape, so validating z/x/y
  // before knowing it would reject legitimate lunar tiles and accept impossible ones.
  const style = typeof query.style === 'string' && query.style ? query.style : 'streets-v2'
  if (!ALLOWED_MAP_STYLES.has(style)) {
    throw new MapTileError(`Unknown map style '${style}' — use one of: ${[...ALLOWED_MAP_STYLES].join(', ')}`)
  }
  const zMax = maxZoomForStyle(style)
  const z = parseTileInt(query.z, 'z')
  if (z < 0 || z > zMax) throw new MapTileError(`'z' must be between 0 and ${zMax} for the '${style}' map`)
  const x = parseTileInt(query.x, 'x')
  const y = parseTileInt(query.y, 'y')
  // Three different grid shapes live behind one route — see tileGridFor. Deriving
  // bounds with a blanket 2^z would 400 the eastern hemisphere of every celestial map
  // AND reject real GIBS tiles at low zoom, where its matrix is not a power of two.
  const [cols, rows] = tileGridFor(style, z)
  if (x < 0 || x >= cols) throw new MapTileError("'x' is out of range for this zoom level")
  if (y < 0 || y >= rows) throw new MapTileError("'y' is out of range for this zoom level")
  const date = parseTileDate(style, query.date)
  // Set by the sandbox glue from the widget's live ctx.theme.dark — a widget never
  // picks a dark id itself (see DARK_STYLE_VARIANT), only whether it's in dark mode.
  const dark = query.dark === '1' || query.dark === 'true'
  // Absent means 1: a widget that never asks for retina must not start paying for
  // (or caching separately) 2x tiles.
  const scale = query.scale === undefined || query.scale === '' ? 1 : parseTileInt(query.scale, 'scale')
  if (!ALLOWED_TILE_SCALES.has(scale)) {
    throw new MapTileError(`'scale' must be one of: ${[...ALLOWED_TILE_SCALES].join(', ')}`)
  }
  return { z, x, y, style, dark, scale, date }
}

/** One Google Maps custom style array — see
 *  https://developers.google.com/maps/documentation/tile/session_tokens for the
 *  `styles` field this rides in. Kept minimal: a handful of `stylers` rules per
 *  feature, not a pixel-exact recreation of any particular basemap. */
type GoogleStyler = { featureType?: string, elementType?: string, stylers: Record<string, string>[] }

const DARK_ROADMAP_STYLE: GoogleStyler[] = [
  { elementType: 'geometry', stylers: [{ color: '#212121' }] },
  { elementType: 'labels.icon', stylers: [{ visibility: 'off' }] },
  { elementType: 'labels.text.fill', stylers: [{ color: '#757575' }] },
  { elementType: 'labels.text.stroke', stylers: [{ color: '#212121' }] },
  { featureType: 'administrative', elementType: 'geometry', stylers: [{ color: '#757575' }] },
  { featureType: 'administrative.land_parcel', stylers: [{ visibility: 'off' }] },
  { featureType: 'administrative.locality', elementType: 'labels.text.fill', stylers: [{ color: '#bdbdbd' }] },
  { featureType: 'poi', elementType: 'labels.text.fill', stylers: [{ color: '#757575' }] },
  { featureType: 'poi.park', elementType: 'geometry', stylers: [{ color: '#181818' }] },
  { featureType: 'road', elementType: 'geometry.fill', stylers: [{ color: '#2c2c2c' }] },
  { featureType: 'road', elementType: 'labels.text.fill', stylers: [{ color: '#8a8a8a' }] },
  { featureType: 'road.highway', elementType: 'geometry', stylers: [{ color: '#3c3c3c' }] },
  { featureType: 'transit', elementType: 'labels.text.fill', stylers: [{ color: '#757575' }] },
  { featureType: 'water', elementType: 'geometry', stylers: [{ color: '#000000' }] },
  { featureType: 'water', elementType: 'labels.text.fill', stylers: [{ color: '#3d3d3d' }] }
]

const DATAVIZ_STYLE: GoogleStyler[] = [
  { elementType: 'geometry', stylers: [{ color: '#f5f5f5' }] },
  { elementType: 'labels.icon', stylers: [{ visibility: 'off' }] },
  { elementType: 'labels.text.fill', stylers: [{ color: '#9e9e9e' }] },
  { elementType: 'labels.text.stroke', stylers: [{ color: '#f5f5f5' }] },
  { featureType: 'administrative.land_parcel', stylers: [{ visibility: 'off' }] },
  { featureType: 'poi', stylers: [{ visibility: 'off' }] },
  { featureType: 'poi.park', elementType: 'geometry', stylers: [{ color: '#e5e5e5' }] },
  { featureType: 'road', elementType: 'geometry', stylers: [{ color: '#ffffff' }] },
  { featureType: 'road.arterial', elementType: 'labels', stylers: [{ visibility: 'off' }] },
  { featureType: 'road.local', elementType: 'labels', stylers: [{ visibility: 'off' }] },
  { featureType: 'transit', stylers: [{ visibility: 'off' }] },
  { featureType: 'water', elementType: 'geometry', stylers: [{ color: '#c9c9c9' }] }
]

const DATAVIZ_DARK_STYLE: GoogleStyler[] = [
  { elementType: 'geometry', stylers: [{ color: '#1a1a1a' }] },
  { elementType: 'labels.icon', stylers: [{ visibility: 'off' }] },
  { elementType: 'labels.text.fill', stylers: [{ color: '#6b6b6b' }] },
  { elementType: 'labels.text.stroke', stylers: [{ color: '#1a1a1a' }] },
  { featureType: 'administrative.land_parcel', stylers: [{ visibility: 'off' }] },
  { featureType: 'poi', stylers: [{ visibility: 'off' }] },
  { featureType: 'road', elementType: 'geometry', stylers: [{ color: '#2b2b2b' }] },
  { featureType: 'road.arterial', elementType: 'labels', stylers: [{ visibility: 'off' }] },
  { featureType: 'road.local', elementType: 'labels', stylers: [{ visibility: 'off' }] },
  { featureType: 'transit', stylers: [{ visibility: 'off' }] },
  { featureType: 'water', elementType: 'geometry', stylers: [{ color: '#0d0d0d' }] }
]

interface GoogleMapOptions {
  mapType: 'roadmap' | 'satellite' | 'terrain'
  styles?: GoogleStyler[]
  /** Overlays drawn on top of the base imagery. 'layerRoadmap' over 'satellite' is
   *  what makes a hybrid (imagery + street names) map; 'layerTraffic' adds live
   *  traffic. Google requires 'layerRoadmap' for terrain to carry any labels. */
  layerTypes?: ('layerRoadmap' | 'layerStreetview' | 'layerTraffic')[]
}

/** Our style family id -> the Google `createSession` body that renders it.
 *  `satellite` (imagery) and the two `topo-v2` ids (terrain) have no custom
 *  `styles` support upstream — same "no dark skin" story as satellite already
 *  had under MapTiler, just for a different reason (Google only honors `styles`
 *  on `roadmap`). */
const GOOGLE_STYLE_FOR_UPSTREAM: Record<string, GoogleMapOptions> = {
  'streets-v2': { mapType: 'roadmap' },
  'streets-v2-dark': { mapType: 'roadmap', styles: DARK_ROADMAP_STYLE },
  satellite: { mapType: 'satellite' },
  hybrid: { mapType: 'satellite', layerTypes: ['layerRoadmap'] },
  // Google requires layerRoadmap on terrain for it to carry roads/labels at all —
  // without it the tiles are bare relief shading with no way to orient.
  'topo-v2': { mapType: 'terrain', layerTypes: ['layerRoadmap'] },
  'topo-v2-dark': { mapType: 'terrain', layerTypes: ['layerRoadmap'] },
  dataviz: { mapType: 'roadmap', styles: DATAVIZ_STYLE },
  'dataviz-dark': { mapType: 'roadmap', styles: DATAVIZ_DARK_STYLE },
  traffic: { mapType: 'roadmap', layerTypes: ['layerTraffic'] },
  'traffic-dark': { mapType: 'roadmap', styles: DARK_ROADMAP_STYLE, layerTypes: ['layerTraffic'] }
}

function googleMapOptionsFor(upstreamStyle: string): GoogleMapOptions {
  return GOOGLE_STYLE_FOR_UPSTREAM[upstreamStyle] || GOOGLE_STYLE_FOR_UPSTREAM['streets-v2']!
}

interface CachedSession {
  session: string
  /** Epoch ms. Refreshed a minute early so an in-flight request never lands on
   *  a session that expires between us reading the cache and Google seeing the
   *  tile request. */
  expiresAt: number
}

const SESSION_REFRESH_BUFFER_MS = 60_000

// One session per (key, upstream style, scale) — module-scoped, so it survives across
// requests within the same Workers isolate (same pattern as rateStore in
// tile.get.ts). A cold isolate just pays for one extra createSession call.
//
// scale is part of the key, not just the request: Google bakes the scale/highDpi
// choice into the SESSION, so a 1x and a 2x session are different tokens serving
// differently-sized tiles. Sharing one token between them would silently serve
// whichever variant happened to be created first.
const sessionCache = new Map<string, CachedSession>()

/** Test-only: drop every cached session so a fresh createSession call is forced. */
export function clearMapSessionCache(): void {
  sessionCache.clear()
}

type FetchLike = typeof fetch

/** Google's own explanation for a rejected request, as a ` — <reason>` suffix, or ''
 *  when the body is unreadable. Best-effort by design: a diagnostic must never be the
 *  thing that throws. */
async function googleErrorReason(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { error?: { message?: string } }
    const message = body?.error?.message
    return message ? ` — ${message}` : ''
  } catch {
    return ''
  }
}

/** Resolve a live Map Tiles API session token for the given upstream style,
 *  creating (or refreshing an expired) one via POST /v1/createSession. Cached in
 *  memory so a pan/zoom session's dozens of tile requests reuse one token instead
 *  of round-tripping createSession per tile. Throws MapTileError(502) when Google
 *  rejects the session request or doesn't respond. */
export async function resolveMapSession(upstreamStyle: string, apiKey: string, scale = 1, fetchImpl: FetchLike = fetch): Promise<string> {
  const cacheKey = `${apiKey}:${upstreamStyle}:${scale}`
  const cached = sessionCache.get(cacheKey)
  if (cached && cached.expiresAt - SESSION_REFRESH_BUFFER_MS > Date.now()) return cached.session

  const { mapType, styles, layerTypes } = googleMapOptionsFor(upstreamStyle)
  let response: Response
  try {
    response = await fetchImpl(`https://tile.googleapis.com/v1/createSession?key=${encodeURIComponent(apiKey)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        mapType,
        language: 'en-US',
        region: 'US',
        ...(styles ? { styles } : {}),
        ...(layerTypes ? { layerTypes } : {}),
        // highDpi only takes effect alongside a 2x/4x scale factor, so the two always
        // travel together.
        ...(scale === 2 ? { scale: 'scaleFactor2x', highDpi: true } : {})
      })
    })
  } catch {
    throw new MapTileError('The map tile provider did not respond', 502)
  }
  if (!response.ok) {
    // Carry Google's OWN reason through instead of a generic refusal. Every realistic
    // cause here is a deployment misconfiguration with a precise, actionable fix, and
    // they are indistinguishable from the outside — the widget just shows blank tiles:
    //   * "Map Tiles API has not been used in project … or it is disabled" -> enable it.
    //   * "Requests from referer <empty> are blocked" -> the key has an HTTP-referrer
    //     application restriction, which can NEVER work here: createSession is a
    //     server-to-server call and sends no referer. Use an unrestricted key (or an
    //     IP-restricted one) for NUXT_GOOGLE_MAPS_API_KEY.
    // Without this, a blank map is unattributable and gets misdiagnosed as a CSP or
    // sizing problem — which has already cost real debugging turns.
    throw new MapTileError(
      `The map tile provider rejected the session request${await googleErrorReason(response)}`,
      502
    )
  }
  const data = (await response.json()) as { session?: string, expiry?: string | number }
  if (!data.session) {
    throw new MapTileError('The map tile provider returned no session token', 502)
  }
  // `expiry` is Unix seconds (as a string, per Google's own examples) — treat it
  // loosely so either shape works rather than trusting one representation.
  const expiryMs = Number(data.expiry) * 1000
  const expiresAt = Number.isFinite(expiryMs) && expiryMs > 0 ? expiryMs : Date.now() + 30 * 60_000
  sessionCache.set(cacheKey, { session: data.session, expiresAt })
  return data.session
}

/** Google's 2D tile endpoint, session + key appended. Centralized so a future
 *  provider swap touches one function. */
export function buildMapTileUpstreamUrl(coords: TileCoords, apiKey: string, session: string): string {
  return `https://tile.googleapis.com/v1/2dtiles/${coords.z}/${coords.x}/${coords.y}?session=${encodeURIComponent(session)}&key=${encodeURIComponent(apiKey)}`
}

/** The NASA Trek WMTS tile URL for a celestial style. Note the ORDER: WMTS is
 *  `{TileMatrix}/{TileRow}/{TileCol}` — row before column, i.e. `{z}/{y}/{x}`, the
 *  opposite of the XYZ convention every other tile source here uses. Getting it
 *  backwards yields a plausible-looking but wrong (transposed) map wherever the grid
 *  happens to be square, and 404s everywhere else. Verified live against the service. */
export function buildCelestialTileUrl(coords: TileCoords): string {
  const style = CELESTIAL_MAP_STYLES[coords.style]
  if (!style) throw new MapTileError(`'${coords.style}' is not a celestial map style`)
  return `${style.base}/${coords.z}/${coords.y}/${coords.x}.jpg`
}
