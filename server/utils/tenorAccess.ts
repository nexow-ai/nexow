// Key resolution + input validation for the Tenor GIF/sticker proxy behind the
// Community Chat tab (see server/api/community/chat/gifs.get.ts). Mirrors
// mapTileAccess.ts: runtimeConfig first, then the request-scoped env fallback
// for Workers, where secrets arrive as a binding and process.env is empty.
//
// Like the map tile proxy, the upstream host here is NEVER attacker-chosen —
// it's Tenor's fixed API plus this platform-held key — so there is no SSRF
// boundary to enforce. The risk this module guards against is cost/quota
// exhaustion (a metered vendor API the platform pays for per request), which
// is why q/limit/pos are all validated before ever reaching the upstream URL.
//
// BEFORE this goes to real (non-dev-key) production traffic: Tenor's API
// terms require attribution ("via Tenor" or the Tenor logo) on results shown
// to end users — the GIF picker UI carries a small attribution line for this
// reason; do not remove it without re-checking the current terms.

import type { H3Event } from 'h3'
import { readEventEnv } from './runtimeEnv'

export class TenorError extends Error {
  constructor(message: string, readonly statusCode = 400) {
    super(message)
    this.name = 'TenorError'
  }
}

const TENOR_API_BASE = 'https://tenor.googleapis.com/v2'
const MAX_LIMIT = 50
const DEFAULT_LIMIT = 20
const MAX_QUERY_LEN = 100
const MAX_POS_LEN = 200

export interface TenorProviderConfig {
  apiKey: string
}

/** The Tenor provider config for this request: the deployment's platform-held
 *  key only. There is no caller-supplied override — a widget/room author
 *  choosing "bring your own Tenor key" would just be BYOK'ing a vendor
 *  account we could equally support via a Connection, and this route exists
 *  specifically for the case where the platform pays. */
export function tenorProviderConfig(event: H3Event): TenorProviderConfig {
  const runtime = useRuntimeConfig(event)
  return {
    apiKey: runtime.tenorApiKey || readEventEnv(event, 'TENOR_API_KEY') || ''
  }
}

export type TenorKind = 'gif' | 'sticker'

export interface TenorQuery {
  q: string
  limit: number
  pos?: string
  kind?: TenorKind
}

/** Image formats the picker and chat bubbles can actually paint in an <img>.
 *  mp4 is omitted on purpose — Tenor often returns it as the only fallback,
 *  and an <img src="….mp4"> is how the Rooms GIF grid used to render empty. */
const TENOR_MEDIA_FILTER = 'gif,tinygif,nanogif,mediumgif,webp_transparent,tinywebp_transparent,gif_transparent'

const PREVIEW_FORMATS = [
  'tinygif', 'nanogif', 'tinywebp_transparent', 'webp_transparent',
  'gif_transparent', 'tinywebp', 'webp', 'gif', 'mediumgif'
] as const

const FULL_FORMATS = [
  'gif', 'mediumgif', 'gif_transparent', 'webp_transparent', 'webp',
  'tinygif', 'nanogif', 'tinywebp_transparent'
] as const

/** Validate a client-requested GIF/sticker search, or throw a user-legible reason. */
export function parseTenorQuery(query: { q?: unknown, limit?: unknown, pos?: unknown, kind?: unknown }): TenorQuery {
  const q = typeof query.q === 'string' ? query.q.trim() : ''
  if (q.length > MAX_QUERY_LEN) {
    throw new TenorError(`'q' must be at most ${MAX_QUERY_LEN} characters`)
  }

  let limit = DEFAULT_LIMIT
  if (query.limit !== undefined) {
    const n = Number(query.limit)
    if (!Number.isInteger(n)) throw new TenorError("'limit' must be an integer")
    limit = Math.min(Math.max(n, 1), MAX_LIMIT)
  }

  let pos: string | undefined
  if (query.pos !== undefined) {
    if (typeof query.pos !== 'string' || query.pos.length > MAX_POS_LEN) {
      throw new TenorError("'pos' is invalid")
    }
    pos = query.pos
  }

  let kind: TenorKind = 'gif'
  if (query.kind !== undefined) {
    if (query.kind !== 'gif' && query.kind !== 'sticker') {
      throw new TenorError("'kind' is invalid")
    }
    kind = query.kind
  }

  return { q, limit, pos, kind }
}

function tenorParams(query: TenorQuery, apiKey: string): URLSearchParams {
  const params = new URLSearchParams({
    key: apiKey,
    client_key: 'nexow',
    limit: String(query.limit),
    contentfilter: 'high',
    media_filter: TENOR_MEDIA_FILTER
  })
  if ((query.kind ?? 'gif') === 'sticker') params.set('searchfilter', 'sticker')
  if (query.pos) params.set('pos', query.pos)
  return params
}

/** Tenor's search endpoint — used once `q` is non-empty. contentfilter=high is
 *  a deliberate, non-configurable moderation default for a public chat
 *  surface. media_filter trims the response to image formats the picker and
 *  bubbles can render; `searchfilter=sticker` is Tenor's real sticker pack. */
export function buildTenorSearchUrl(query: TenorQuery, apiKey: string): string {
  const params = tenorParams(query, apiKey)
  params.set('q', query.q)
  return `${TENOR_API_BASE}/search?${params.toString()}`
}

/** Tenor's featured (trending) endpoint — used when `q` is empty, so the
 *  picker has content before the user types anything. */
export function buildTenorFeaturedUrl(query: TenorQuery, apiKey: string): string {
  return `${TENOR_API_BASE}/featured?${tenorParams(query, apiKey).toString()}`
}

export interface TenorResult {
  id: string
  previewUrl: string
  fullUrl: string
  width: number
  height: number
}

export interface TenorSearchResponse {
  next: string | null
  results: TenorResult[]
}

interface TenorApiMediaFormat {
  url?: string
  dims?: [number, number]
}

interface TenorApiResult {
  id?: string
  media_formats?: Record<string, TenorApiMediaFormat>
}

interface TenorApiResponse {
  next?: string
  results?: TenorApiResult[]
}

function firstFormat(
  formats: Record<string, TenorApiMediaFormat> | undefined,
  names: readonly string[]
): TenorApiMediaFormat | undefined {
  if (!formats) return undefined
  for (const name of names) {
    const format = formats[name]
    if (format?.url) return format
  }
  return undefined
}

/** Trims Tenor's verbose payload down to what the client actually needs,
 *  decoupling it from Tenor's own response schema. Malformed entries (missing
 *  id or a usable *image* format) are dropped rather than surfaced as errors —
 *  one bad result shouldn't fail the whole search, and an mp4-only result
 *  would only show up as a broken <img> in the picker. */
export function toTenorSearchResponse(payload: TenorApiResponse): TenorSearchResponse {
  const results: TenorResult[] = []
  for (const item of payload.results ?? []) {
    const preview = firstFormat(item.media_formats, PREVIEW_FORMATS)
    const full = firstFormat(item.media_formats, FULL_FORMATS) ?? preview
    if (!item.id || !full?.url || !preview?.url) continue
    results.push({
      id: item.id,
      fullUrl: full.url,
      previewUrl: preview.url,
      width: preview.dims?.[0] ?? full.dims?.[0] ?? 0,
      height: preview.dims?.[1] ?? full.dims?.[1] ?? 0
    })
  }
  return { next: payload.next && payload.next.length > 0 ? payload.next : null, results }
}
