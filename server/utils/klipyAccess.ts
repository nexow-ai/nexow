// Key resolution + input validation for the KLIPY GIF/sticker/meme proxy
// behind /api/community/chat/gifs. Mirrors mapTileAccess.ts: runtimeConfig
// first, then the request-scoped env fallback for Workers.
//
// The upstream host is NEVER attacker-chosen — it's KLIPY's fixed API plus
// this platform-held key — so there is no SSRF boundary. q/limit/pos are
// validated before the upstream URL is built (quota, not SSRF).
//
// KLIPY terms require "Search KLIPY" on the search field and a via-KLIPY
// attribution line on results. Do not drop those without re-checking terms.
// GIFs and stickers use KLIPY's Tenor-compatible v2 API
// (api.klipy.com/v2/{search,featured}). Memes use the native v1 API.

import type { H3Event } from 'h3'
import { readEventEnv } from './runtimeEnv'

export class KlipyError extends Error {
  constructor(message: string, readonly statusCode = 400) {
    super(message)
    this.name = 'KlipyError'
  }
}

const KLIPY_V2_BASE = 'https://api.klipy.com/v2'
const KLIPY_V1_BASE = 'https://api.klipy.com/api/v1'
const MAX_LIMIT = 50
const DEFAULT_LIMIT = 20
const MAX_QUERY_LEN = 100
const MAX_POS_LEN = 200

export interface KlipyProviderConfig {
  apiKey: string
}

export function klipyProviderConfig(event: H3Event): KlipyProviderConfig {
  const runtime = useRuntimeConfig(event)
  return {
    apiKey: runtime.klipyApiKey || readEventEnv(event, 'KLIPY_API_KEY') || ''
  }
}

export type KlipyKind = 'gif' | 'sticker' | 'meme'

export interface KlipyQuery {
  q: string
  limit: number
  pos?: string
  kind?: KlipyKind
}

const KLIPY_MEDIA_FILTER = 'gif,tinygif,nanogif,mediumgif,webp_transparent,tinywebp_transparent,gif_transparent'

const PREVIEW_FORMATS = [
  'tinygif', 'nanogif', 'tinywebp_transparent', 'webp_transparent',
  'gif_transparent', 'tinywebp', 'webp', 'gif', 'mediumgif'
] as const

const FULL_FORMATS = [
  'gif', 'mediumgif', 'gif_transparent', 'webp_transparent', 'webp',
  'tinygif', 'nanogif', 'tinywebp_transparent'
] as const

export function parseKlipyQuery(query: { q?: unknown, limit?: unknown, pos?: unknown, kind?: unknown }): KlipyQuery {
  const q = typeof query.q === 'string' ? query.q.trim() : ''
  if (q.length > MAX_QUERY_LEN) {
    throw new KlipyError(`'q' must be at most ${MAX_QUERY_LEN} characters`)
  }

  let limit = DEFAULT_LIMIT
  if (query.limit !== undefined) {
    const n = Number(query.limit)
    if (!Number.isInteger(n)) throw new KlipyError("'limit' must be an integer")
    limit = Math.min(Math.max(n, 1), MAX_LIMIT)
  }

  let pos: string | undefined
  if (query.pos !== undefined) {
    if (typeof query.pos !== 'string' || query.pos.length > MAX_POS_LEN) {
      throw new KlipyError("'pos' is invalid")
    }
    pos = query.pos
  }

  let kind: KlipyKind = 'gif'
  if (query.kind !== undefined) {
    if (query.kind !== 'gif' && query.kind !== 'sticker' && query.kind !== 'meme') {
      throw new KlipyError("'kind' is invalid")
    }
    kind = query.kind
  }

  return { q, limit, pos, kind }
}

function v2Params(query: KlipyQuery, apiKey: string): URLSearchParams {
  const params = new URLSearchParams({
    key: apiKey,
    client_key: 'nexow',
    limit: String(query.limit),
    contentfilter: 'high',
    media_filter: KLIPY_MEDIA_FILTER
  })
  if ((query.kind ?? 'gif') === 'sticker') params.set('searchfilter', 'sticker')
  if (query.pos) params.set('pos', query.pos)
  return params
}

/** KLIPY v2 search — used for GIFs/stickers once `q` is non-empty. */
export function buildKlipySearchUrl(query: KlipyQuery, apiKey: string): string {
  if ((query.kind ?? 'gif') === 'meme') return buildKlipyNativeUrl(query, apiKey, 'search')
  const params = v2Params(query, apiKey)
  params.set('q', query.q)
  return `${KLIPY_V2_BASE}/search?${params.toString()}`
}

/** KLIPY v2 featured (trending) — used for GIFs/stickers when `q` is empty. */
export function buildKlipyFeaturedUrl(query: KlipyQuery, apiKey: string): string {
  if ((query.kind ?? 'gif') === 'meme') return buildKlipyNativeUrl(query, apiKey, 'trending')
  return `${KLIPY_V2_BASE}/featured?${v2Params(query, apiKey).toString()}`
}

/** Native v1 memes: GET /api/v1/{key}/memes/{search|trending}. */
function buildKlipyNativeUrl(query: KlipyQuery, apiKey: string, action: 'search' | 'trending'): string {
  const page = query.pos && /^\d+$/.test(query.pos) ? query.pos : '1'
  const params = new URLSearchParams({
    per_page: String(query.limit),
    page,
    rating: 'g'
  })
  if (action === 'search') params.set('q', query.q)
  return `${KLIPY_V1_BASE}/${encodeURIComponent(apiKey)}/memes/${action}?${params.toString()}`
}

export interface KlipyResult {
  id: string
  previewUrl: string
  fullUrl: string
  width: number
  height: number
}

export interface KlipySearchResponse {
  next: string | null
  results: KlipyResult[]
}

interface V2MediaFormat {
  url?: string
  dims?: [number, number]
}

interface V2Result {
  id?: string
  media_formats?: Record<string, V2MediaFormat>
}

interface V2Response {
  next?: string
  results?: V2Result[]
}

interface NativeSize {
  url?: string
  width?: number
  height?: number
}

interface NativeItem {
  id?: string | number
  slug?: string
  file?: Record<string, Record<string, NativeSize>>
}

interface NativeResponse {
  data?: {
    data?: NativeItem[]
    current_page?: number
    last_page?: number
  }
}

function firstV2Format(
  formats: Record<string, V2MediaFormat> | undefined,
  names: readonly string[]
): V2MediaFormat | undefined {
  if (!formats) return undefined
  for (const name of names) {
    const format = formats[name]
    if (format?.url) return format
  }
  return undefined
}

function firstNativeSize(
  file: Record<string, Record<string, NativeSize>> | undefined,
  formats: readonly string[],
  sizes: readonly string[]
): NativeSize | undefined {
  if (!file) return undefined
  for (const format of formats) {
    const bucket = file[format]
    if (!bucket) continue
    for (const size of sizes) {
      if (bucket[size]?.url) return bucket[size]
    }
  }
  return undefined
}

function fromV2(payload: V2Response): KlipySearchResponse {
  const results: KlipyResult[] = []
  for (const item of payload.results ?? []) {
    const preview = firstV2Format(item.media_formats, PREVIEW_FORMATS)
    const full = firstV2Format(item.media_formats, FULL_FORMATS) ?? preview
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

function fromNative(payload: NativeResponse): KlipySearchResponse {
  const results: KlipyResult[] = []
  for (const item of payload.data?.data ?? []) {
    const preview = firstNativeSize(item.file, ['webp', 'gif', 'png', 'jpg'], ['xs', 'sm', 'md', 'hd'])
    const full = firstNativeSize(item.file, ['gif', 'webp', 'png'], ['md', 'hd', 'sm', 'xs']) ?? preview
    const id = item.id != null ? String(item.id) : item.slug
    if (!id || !full?.url || !preview?.url) continue
    results.push({
      id,
      fullUrl: full.url,
      previewUrl: preview.url,
      width: preview.width ?? full.width ?? 0,
      height: preview.height ?? full.height ?? 0
    })
  }
  const page = payload.data?.current_page ?? 1
  const last = payload.data?.last_page ?? page
  return { next: page < last ? String(page + 1) : null, results }
}

/** Trims a KLIPY v2 or native v1 payload to the client shape. Malformed
 *  entries are dropped rather than failing the whole search. */
export function toKlipySearchResponse(payload: V2Response | NativeResponse): KlipySearchResponse {
  if (payload && typeof payload === 'object' && 'results' in payload && Array.isArray(payload.results)) {
    return fromV2(payload)
  }
  return fromNative(payload as NativeResponse)
}
