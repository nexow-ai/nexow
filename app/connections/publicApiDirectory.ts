// The keyless Public APIs directory — the browsable half of the `public_apis`
// connector. The venue itself is one row in the catalog; this is what is INSIDE
// it: ~700 authentication-free https APIs the widget runtime can call through
// ctx.data.http() with no credential at all.
//
// The JSON is ~150KB, which is far too much to sit in the panel's chunk for a tab
// most sessions never open — so it is imported dynamically and memoized here.
// Everything else in this module is pure so the filtering can be unit-tested
// without mounting the panel.

/** One directory entry, as emitted by scripts/generate-public-apis.mjs. */
export interface PublicApi {
  name: string
  description: string
  /** Documentation / homepage link — NOT an endpoint. */
  url: string
  category: string
  /** Whether the upstream sends CORS headers. Irrelevant to ctx.data.http() (it
   *  proxies server-side); it only decides browser-direct eligibility. */
  cors: 'yes' | 'no' | 'unknown'
}

export interface PublicApiCategory {
  id: string
  name: string
  count: number
}

export interface PublicApiDirectory {
  source: string
  criteria: { auth: string; https: boolean }
  count: number
  categories: PublicApiCategory[]
  apis: PublicApi[]
}

let _cache: Promise<PublicApiDirectory> | null = null

/** Load (once) the generated directory. Safe to call from every mount. */
export function loadPublicApiDirectory(): Promise<PublicApiDirectory> {
  if (!_cache) {
    _cache = import('~/assets/connections/public_apis_directory.json').then(
      (m) => (m.default ?? m) as unknown as PublicApiDirectory
    )
  }
  return _cache
}

/** Test seam: drop the memoized module so a fresh import is taken next time. */
export function __resetPublicApiDirectory(): void {
  _cache = null
}

export interface PublicApiFilter {
  /** Free text matched against the API name AND its description — the description
   *  is where the useful words live ("holidays", "exchange rates"), so a
   *  name-only search (what the venue catalog does) would miss most intent. */
  search?: string
  /** Category ids — ANY match. Empty means every category. */
  categories?: string[]
  /** CORS values — ANY match. Empty means every value. */
  cors?: PublicApi['cors'][]
}

export function filterPublicApis(apis: PublicApi[], filter: PublicApiFilter = {}): PublicApi[] {
  const query = (filter.search ?? '').trim().toLocaleLowerCase()
  const cats = filter.categories ?? []
  const cors = filter.cors ?? []
  return apis.filter((api) => {
    if (cats.length && !cats.includes(api.category)) return false
    if (cors.length && !cors.includes(api.cors)) return false
    if (!query) return true
    return (
      api.name.toLocaleLowerCase().includes(query) ||
      api.description.toLocaleLowerCase().includes(query)
    )
  })
}

/** How many entries each category contributes to an already-filtered list — the
 *  counts shown on the category chips, so they reflect the search box too. */
export function countByCategory(apis: PublicApi[]): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const api of apis) counts[api.category] = (counts[api.category] ?? 0) + 1
  return counts
}

// ── pinning one directory entry to a widget conversation ────────────────────
// The composer pins CONNECTIONS by venue id. A directory entry is not a venue —
// there are ~700 of them and none has an adapter — but it is exactly what a keyless
// widget ends up calling, so it has to be pinnable too. The id is namespaced under
// the venue that owns the directory, which keeps one flat `venueIds` list (already
// persisted and synced) and lets every consumer that only knows venues ignore these
// entries harmlessly: getVenue('public_apis:cat-facts') is simply undefined.

/** Prefix marking a pinned directory entry inside the composer's venue list. */
export const PUBLIC_API_PIN_PREFIX = `${'public_apis'}:`

/** Host of a docs link, without `www.` — the part that tells two same-named entries
 *  apart. Falls back to the raw url for anything unparseable. */
function docsHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}

/**
 * Stable id for one directory entry: its slugified name, plus the host of its docs
 * link.
 *
 * The name alone is NOT unique — the upstream list carries two "Cat Facts", two
 * "SpaceX", two "QR code" and eight more such pairs, each a different API. Pinning by
 * name would have made those pairs the same pin, so ticking one would tick the other
 * and the model would be handed whichever docs link came first. The host is what
 * distinguishes them, and it keeps the id readable (`public_apis:cat-facts@catfact.ninja`)
 * in storage and in the prompt.
 */
export function publicApiPinId(api: Pick<PublicApi, 'name' | 'url'>): string {
  const slug = api.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
  return `${PUBLIC_API_PIN_PREFIX}${slug}@${docsHost(api.url)}`
}

/** Is this pinned id a directory entry rather than a venue? */
export function isPublicApiPin(id: string): boolean {
  return id.startsWith(PUBLIC_API_PIN_PREFIX)
}

/** The entry a pinned id refers to, or null when the directory no longer carries it
 *  (it is regenerated from an upstream list, so entries do disappear). */
export function findPublicApiByPin(apis: PublicApi[], id: string): PublicApi | null {
  if (!isPublicApiPin(id)) return null
  return apis.find((api) => publicApiPinId(api) === id) ?? null
}

/** How a pinned entry is described to the model: what it is and where its docs are.
 *  The directory carries no endpoint (only a documentation link), so this says so —
 *  a made-up endpoint is worse than a link the model reads with web search. */
export function publicApiPinNote(api: PublicApi): string {
  return `${api.name} — ${api.description} Keyless HTTPS API, call it with ctx.data.http(). Docs: ${api.url}`
}
