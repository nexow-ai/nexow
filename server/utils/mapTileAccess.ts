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
 *  — validated here so an unknown/malformed value can't reach the provider. */
export const ALLOWED_MAP_STYLES = new Set(['streets-v2', 'satellite', 'topo-v2', 'dataviz'])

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
export function parseTileCoords(query: { z?: unknown, x?: unknown, y?: unknown, style?: unknown }): TileCoords {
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
  return { z, x, y, style }
}

/** MapTiler's raster tile endpoint, key appended server-side. Centralized so a
 *  future provider swap (see docs on the server-side-proxy ToS check that must
 *  happen before this goes to real production traffic) touches one function. */
export function buildMapTileUpstreamUrl(coords: TileCoords, apiKey: string): string {
  return `https://api.maptiler.com/maps/${coords.style}/${coords.z}/${coords.x}/${coords.y}.png?key=${encodeURIComponent(apiKey)}`
}
