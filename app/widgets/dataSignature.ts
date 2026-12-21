// What a widget's data call looks like once it is frozen into a published endpoint.
//
// A widget built on a KEYED connection is unusable by anyone else: the bridge
// throws "Connect <venue> to use this data" (useWidgetBridge.resolve) and the
// viewer is asked to open a brokerage account to look at a chart. Profile data
// APIs let the author publish the specific reads their widget performs, served
// from cache and refreshed server-side with the author's own credential.
//
// "The specific reads" is the whole safety story, and this module is where it is
// defined. Two rules, both enforced here rather than at any call site:
//
//   1. ONLY READS THAT ARE SAFE TO SHARE. `account` and `positions` are reads too,
//      but they return the author's balance, NAV, P&L and open book — publishing
//      them would hand a stranger the author's finances. `order`/`closePosition`
//      move money; `upsert`/`delete` destroy data; `scrape` bills a third party per
//      call; `http` and `asset` are already credential-free, so publishing them only
//      builds an open proxy. None of them can be published, and the split is exhaustive over
//      WidgetDataApi so a NEW ctx.data method cannot become publishable by default
//      (test/widgets/dataSignature.test.ts fails until it is classified).
//
//   2. ONLY CALLS THE WIDGET ACTUALLY MADE. A published endpoint replays a frozen
//      variant, not an arbitrary request. Params split in two:
//        • SCALAR params travel in the public URL and are the ones an author may
//          widen into an enum (`?symbol=EUR_USD`).
//        • OPAQUE params (a query vector, a SQL string, a nested params object)
//          never appear in the URL and are replayed verbatim from storage. They
//          are part of the variant's identity via a hash, so two calls that differ
//          only in their opaque half stay distinct.
//      A request whose scalars do not match a stored variant is a 404 — reached
//      before any credential is touched.
//
// Pure: no Vue, no Nuxt, no I/O. Imported by the bridge (recording), the publish
// dialog (display), and the Nitro route (matching), so all three agree by
// construction.

import type { WidgetDataApi } from '~/connections/contract'

/** Reads a profile data API may serve. `subscribe` is absent on purpose — it
 *  normalizes to `history` (a published feed is polled at its TTL, never socketed). */
export const PUBLISHABLE_DATA_METHODS = [
  'history',
  'query',
  'sheet',
  'sheetTabs',
  'collections',
  'collection',
  'search',
  'retrieve',
  'scroll',
  'count',
  'feed',
  'optionsChain',
  'economy',
  'venueGet',
  'customApi'
] as const

/** Never publishable, each for its own reason — see the header. Listed (rather
 *  than inferred as "the rest") so the union below can be checked exhaustively. */
export const BLOCKED_DATA_METHODS = [
  'account',
  'positions',
  'order',
  'closePosition',
  'upsert',
  'delete',
  'scrape',
  // Changes on the owner's account, and an MCP server's whole tool list: never for strangers.
  'venueSend',
  'mcpTools',
  'mcpCall',
  'http',
  // The owner's calendar and mailbox: PRIVATE personal data. A published endpoint would
  // serve it to strangers from the author's own Google token.
  'calendar',
  'calendarBusy',
  'mail',
  'mailThread',
  'chats',
  'chatMessages',
  // Same reason as `http`, which it is built on: already credential-free, so a
  // published `asset` endpoint would be a pure open proxy — and a BINARY one, which
  // makes it a more attractive host for someone else's payload than the JSON path.
  'asset',
  'subscribe'
] as const

export type PublishableDataMethod = (typeof PUBLISHABLE_DATA_METHODS)[number]
export type BlockedDataMethod = (typeof BLOCKED_DATA_METHODS)[number]

/** Compile-time proof that the two lists together cover ctx.data exactly. A new
 *  method on WidgetDataApi breaks this until it is classified in one of them. */
type _ClassifiedIsExhaustive =
  Exclude<keyof WidgetDataApi, PublishableDataMethod | BlockedDataMethod> extends never
    ? Exclude<PublishableDataMethod | BlockedDataMethod, keyof WidgetDataApi> extends never
      ? true
      : ['unknown method classified', Exclude<PublishableDataMethod | BlockedDataMethod, keyof WidgetDataApi>]
    : ['unclassified ctx.data method', Exclude<keyof WidgetDataApi, PublishableDataMethod | BlockedDataMethod>]
const _exhaustive: _ClassifiedIsExhaustive = true
void _exhaustive

const PUBLISHABLE = new Set<string>(PUBLISHABLE_DATA_METHODS)

export function isPublishableDataMethod(method: string): method is PublishableDataMethod {
  return PUBLISHABLE.has(method)
}

/**
 * How many distinct calls one widget may remember.
 *
 * Lives here rather than in ~/widgets/db because ~/widgets/db imports the sync
 * backends and they import it back — a runtime value crossing that cycle would
 * be undefined on one side. MAX_DRAFT_CHARS sits in ~/widgets/db/prune for the
 * same reason.
 */
export const MAX_WIDGET_DATA_CALLS = 32

/** A scalar a param may hold to be URL-addressable. */
export type ScalarParam = string | number | boolean

/**
 * Params that travel in the public URL, per method, in a stable order.
 *
 * `connectionId` and `account` are deliberately absent from EVERY entry: they are
 * the author's private routing (which of their OANDA tokens, which sub-account),
 * resolved server-side from the endpoint row. Putting them in a public URL would
 * publish the author's internal connection ids for no benefit.
 */
const SCALAR_PARAMS: Record<PublishableDataMethod, readonly string[]> = {
  history: ['symbol', 'interval', 'limit'],
  query: ['database', 'limit'],
  sheet: ['sheet', 'range', 'header', 'limit'],
  sheetTabs: [],
  collections: [],
  collection: ['collection'],
  search: ['collection', 'using', 'limit', 'scoreThreshold', 'withPayload', 'withVector'],
  retrieve: ['collection', 'withPayload', 'withVector'],
  scroll: ['collection', 'limit', 'offset', 'withPayload', 'withVector'],
  count: ['collection'],
  feed: ['channel', 'query', 'limit'],
  optionsChain: [
    'underlying', 'expiration', 'expirationGte', 'expirationLte',
    'type', 'strikeGte', 'strikeLte', 'limit'
  ],
  economy: ['dataset', 'dateGte', 'dateLte', 'limit', 'sort'],
  venueGet: ['path'],
  customApi: ['path']
}

/**
 * Params replayed verbatim from storage and never exposed in the URL.
 *
 * Three kinds end up here: values too large to be a URL segment (`vector`, `ids`,
 * `points`), values that would read as an injection surface if they were
 * addressable (`sql`), and nested objects a query string cannot faithfully carry
 * (`filter`, `params`). They still shape the variant's identity — see opaqueKey.
 */
const OPAQUE_PARAMS: Record<PublishableDataMethod, readonly string[]> = {
  history: [],
  // `spreadsheet` is opaque, not a URL scalar: for a file shared as "anyone with
  // the link can view", the id IS the link — publishing it in the endpoint URL
  // would hand every reader of that URL direct access to the author's file,
  // outside the endpoint's own cache and rate limits.
  query: ['sql'],
  sheet: ['spreadsheet'],
  sheetTabs: ['spreadsheet'],
  collections: [],
  collection: [],
  search: ['vector', 'id', 'filter'],
  retrieve: ['ids'],
  scroll: ['filter'],
  count: ['filter'],
  feed: [],
  optionsChain: [],
  economy: [],
  venueGet: ['params'],
  customApi: ['params']
}

export function scalarParamsFor(method: PublishableDataMethod): readonly string[] {
  return SCALAR_PARAMS[method]
}

export function opaqueParamsFor(method: PublishableDataMethod): readonly string[] {
  return OPAQUE_PARAMS[method]
}

/** One frozen call: a method on a venue with the exact params it was made with. */
export interface WidgetDataCall {
  method: PublishableDataMethod
  venueId: string
  /** URL-addressable half, in SCALAR_PARAMS order. */
  scalars: Record<string, ScalarParam>
  /** Replayed-verbatim half. Absent when the method has none. */
  opaque?: Record<string, unknown>
}

function isScalar(v: unknown): v is ScalarParam {
  return typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))
}

/** Deterministic stringify: object keys sorted at every depth, so two structurally
 *  equal params hash alike regardless of construction order. */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(',')}}`
}

/** FNV-1a, 32-bit, hex. Identity only — never a security boundary, so a short
 *  non-cryptographic digest is the right tool (and stays synchronous, which
 *  crypto.subtle would not). */
export function shortHash(input: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h.toString(16).padStart(8, '0')
}

/**
 * Canonicalize one observed ctx.data call into a frozen variant.
 *
 * Returns null when the method is not publishable, when the venue is unknown, or
 * when a scalar param holds a non-scalar — all "do not publish this", never a throw:
 * this runs inside the bridge's hot path and must never break a working widget.
 */
export function dataSignature(
  method: string,
  venueId: string,
  params: Record<string, unknown> | undefined
): WidgetDataCall | null {
  const m = method === 'subscribe' ? 'history' : method
  if (!isPublishableDataMethod(m)) return null
  const venue = String(venueId || '').trim()
  if (!venue) return null

  const src = params ?? {}
  const scalars: Record<string, ScalarParam> = {}
  for (const key of SCALAR_PARAMS[m]) {
    const v = src[key]
    if (v === undefined || v === null) continue
    if (!isScalar(v)) return null
    scalars[key] = v
  }

  const opaque: Record<string, unknown> = {}
  for (const key of OPAQUE_PARAMS[m]) {
    const v = src[key]
    if (v === undefined || v === null) continue
    opaque[key] = v
  }

  const call: WidgetDataCall = { method: m, venueId: venue, scalars }
  if (Object.keys(opaque).length) call.opaque = opaque
  return call
}

/** Identity of a variant: method + venue + BOTH halves. Two calls differing only
 *  in their query vector are different variants and must not collapse. */
export function signatureKey(call: WidgetDataCall): string {
  return [
    call.method,
    call.venueId,
    stableStringify(call.scalars),
    call.opaque ? shortHash(stableStringify(call.opaque)) : ''
  ].join('|')
}

/** Identity of the URL a variant answers on — the scalar half only. Two variants
 *  sharing this key are indistinguishable to a caller; the publish RPC keeps the
 *  first and drops the rest rather than serving an ambiguous endpoint. */
export function urlKey(call: Pick<WidgetDataCall, 'method' | 'venueId' | 'scalars'>): string {
  return [call.method, call.venueId, stableStringify(call.scalars)].join('|')
}

/** URL segment naming the endpoint: `history-oanda`, and a disambiguating suffix
 *  when one widget publishes several variants of the same method+venue. */
export function endpointSlug(call: WidgetDataCall, collides = false): string {
  const base = `${call.method}-${call.venueId}`.toLowerCase().replace(/[^a-z0-9-]+/g, '-')
  return collides ? `${base}-${shortHash(signatureKey(call))}` : base
}

/** Canonical string for one concrete request's scalars — the cache key, and what
 *  an incoming URL is matched against. Values are compared as STRINGS because a
 *  query string cannot preserve `5` vs `'5'`. */
export function paramKey(scalars: Record<string, ScalarParam>): string {
  const entries = Object.entries(scalars)
    .filter(([, v]) => v !== undefined && v !== null)
    .map(([k, v]) => [k, String(v)] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return entries.map(([k, v]) => `${k}=${v}`).join('&')
}
