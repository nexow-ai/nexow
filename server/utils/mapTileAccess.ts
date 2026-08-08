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
export const ALLOWED_MAP_STYLES = new Set([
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

/** The highest zoom a widget may request. Google's 2D tiles go deeper than the 19
 *  this used to cap at, and 19 is roughly "city block" — one or two levels short of
 *  reading a street. Beyond available imagery Google answers 404, which tile.get.ts
 *  already passes through as a normal condition rather than an error, so the ceiling
 *  only needs to bound the tile grid, not guess at coverage. */
export const MAX_TILE_ZOOM = 22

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
 *  route exists specifically for the case where the platform pays. Falls back to the
 *  bare GOOGLE_API_KEY placeholder (a single Google Cloud API key can be enabled for
 *  multiple APIs, Maps included) when no maps-specific var is set. */
export function mapTileProviderConfig(event: H3Event): MapTileProviderConfig {
  const runtime = useRuntimeConfig(event)
  return {
    apiKey:
      runtime.googleMapsApiKey ||
      readEventEnv(event, 'GOOGLE_MAPS_API_KEY') ||
      readEventEnv(event, 'GOOGLE_API_KEY') ||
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
export function parseTileCoords(query: { z?: unknown, x?: unknown, y?: unknown, style?: unknown, dark?: unknown, scale?: unknown }): TileCoords {
  const z = parseTileInt(query.z, 'z')
  if (z < 0 || z > MAX_TILE_ZOOM) throw new MapTileError(`'z' must be between 0 and ${MAX_TILE_ZOOM}`)
  const x = parseTileInt(query.x, 'x')
  const y = parseTileInt(query.y, 'y')
  const maxTile = 2 ** z
  if (x < 0 || x >= maxTile) throw new MapTileError("'x' is out of range for this zoom level")
  if (y < 0 || y >= maxTile) throw new MapTileError("'y' is out of range for this zoom level")
  const style = typeof query.style === 'string' && query.style ? query.style : 'streets-v2'
  if (!ALLOWED_MAP_STYLES.has(style)) {
    throw new MapTileError(`Unknown map style '${style}' — use one of: ${[...ALLOWED_MAP_STYLES].join(', ')}`)
  }
  // Set by the sandbox glue from the widget's live ctx.theme.dark — a widget never
  // picks a dark id itself (see DARK_STYLE_VARIANT), only whether it's in dark mode.
  const dark = query.dark === '1' || query.dark === 'true'
  // Absent means 1: a widget that never asks for retina must not start paying for
  // (or caching separately) 2x tiles.
  const scale = query.scale === undefined || query.scale === '' ? 1 : parseTileInt(query.scale, 'scale')
  if (!ALLOWED_TILE_SCALES.has(scale)) {
    throw new MapTileError(`'scale' must be one of: ${[...ALLOWED_TILE_SCALES].join(', ')}`)
  }
  return { z, x, y, style, dark, scale }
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
