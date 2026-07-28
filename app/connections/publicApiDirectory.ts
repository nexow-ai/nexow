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
