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
export const ALLOWED_MAP_STYLES = new Set(['streets-v2', 'satellite', 'topo-v2', 'dataviz'])

/** MapTiler's dark-mode counterpart for each style family that has one (confirmed
 *  against MapTiler's own style catalog — not every family does: raster imagery
 *  like `satellite` has no light/dark skin, so it's simply absent here and
 *  resolveUpstreamStyle falls back to the base id). Server-side only: the widget
 *  and the sandbox glue never learn these ids, they just pass `dark` through. */
export const DARK_STYLE_VARIANT: Partial<Record<string, string>> = {
  'streets-v2': 'streets-v2-dark',
  'topo-v2': 'topo-v2-dark',
  dataviz: 'dataviz-dark'
}

/** The actual MapTiler style id to request upstream — the base family in light
 *  mode, its dark counterpart in dark mode when one exists. Centralized so the
 *  edge cache key (the full request URL, including `dark`) and the upstream URL
 *  can never disagree about which variant was served. */
export function resolveUpstreamStyle(style: string, dark: boolean): string {
  return (dark && DARK_STYLE_VARIANT[style]) || style
}

export interface MapTileProviderConfig {
  apiKey: string
  defaultStyle: string
}

/** The map-tile provider config for this request: the deployment's platform-held
 *  key only — unlike remoteBrowserConfig, there is no caller-supplied override,
 *  since a widget author choosing "bring your own map key" would just be BYOK'ing a
 *  vendor account we could equally support via a Connection, and this route exists
 *  specifically for the case where the platform pays. */
export function mapTileProviderConfig(event: H3Event): MapTileProviderConfig {
  const runtime = useRuntimeConfig(event)
  return {
    apiKey: runtime.mapTilerApiKey || readEventEnv(event, 'MAPTILER_API_KEY') || '',
    defaultStyle: runtime.mapTilerStyle || 'streets-v2'
  }
}

export interface TileCoords {
  z: number
  x: number
  y: number
  style: string
  dark: boolean
}

function parseTileInt(raw: unknown, name: string): number {
  const n = Number(raw)
  if (!Number.isInteger(n)) throw new MapTileError(`'${name}' must be an integer`)
  return n
}

/** Validate a widget-requested tile coordinate + style, or throw a user-legible
 *  reason. z is capped at 19 (typical raster-provider ceiling); x/y must fall
 *  within the tile grid for that zoom, which also catches the negative/huge values
 *  a malformed widget (or a scripted abuse attempt) might send. */
export function parseTileCoords(query: { z?: unknown, x?: unknown, y?: unknown, style?: unknown, dark?: unknown }): TileCoords {
  const z = parseTileInt(query.z, 'z')
  if (z < 0 || z > 19) throw new MapTileError("'z' must be between 0 and 19")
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
  return { z, x, y, style, dark }
}

/** MapTiler's raster tile endpoint, key appended server-side. Centralized so a
 *  future provider swap (see docs on the server-side-proxy ToS check that must
 *  happen before this goes to real production traffic) touches one function. */
export function buildMapTileUpstreamUrl(coords: TileCoords, apiKey: string): string {
  const style = resolveUpstreamStyle(coords.style, coords.dark)
  return `https://api.maptiler.com/maps/${style}/${coords.z}/${coords.x}/${coords.y}.png?key=${encodeURIComponent(apiKey)}`
}
