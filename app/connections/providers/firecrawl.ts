// Firecrawl — scrape-to-markdown API for LLM pipelines (docs.firecrawl.dev). Wired
// to ctx.data.scrape({ url, provider: 'firecrawl' }): the proxy at
// /api/connections/firecrawl attaches the stored key and calls Firecrawl's own
// fixed API host, which does the actual fetch of the TARGET page — see
// server/utils/firecrawl.ts. No connect-time validate(), deliberately: the API is
// POST + Bearer auth (the open-HTTP proxy's GET-only pinger cannot probe it,
// same stance as Browserbase), and unlike a database's free "SELECT 1", a real
// Firecrawl scrape spends the user's own plan credits — not a price worth paying
// just to confirm a key is well-formed.

import type { Candle, DataParams, ScrapeParams, ScrapeResult } from '~/connections/contract'
import type { MarketProvider, ProviderConnection } from './lib/types'

// ---------------------------------------------------------------------------
// Result mapping (pure, browser-safe). The network call + key attachment + size
// capping live server-side (server/utils/firecrawl.ts); this only reshapes
// Firecrawl's already-capped response into the normalized ScrapeResult, mirroring
// mapClickhouseResult in ./clickhouse.ts.
// ---------------------------------------------------------------------------

interface FirecrawlRawData {
  markdown?: string
  html?: string
  links?: string[]
  metadata?: {
    title?: string | string[]
    description?: string | string[]
    url?: string
    sourceURL?: string
  }
}

/** Firecrawl's `title`/`description` metadata fields are sometimes an array
 *  (multiple <title>-like tags on the page) — take the first, like a browser
 *  tab does. */
function firstString(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? v[0] : v
}

export function mapFirecrawlResult(raw: FirecrawlRawData | null | undefined, requestedUrl: string): ScrapeResult {
  const meta = raw?.metadata
  return {
    provider: 'firecrawl',
    url: meta?.url || meta?.sourceURL || requestedUrl,
    title: firstString(meta?.title),
    description: firstString(meta?.description),
    markdown: raw?.markdown,
    html: raw?.html,
    links: raw?.links
  }
}

// ---------------------------------------------------------------------------
// Proxy transport. The connection stores the Firecrawl API key as apiKey; it
// rides in the POST body (never a header the browser sets, so it never touches
// this origin's request logs) to the Nitro proxy, which attaches it as a Bearer
// header for the one call to Firecrawl.
// ---------------------------------------------------------------------------

async function runScrape(apiKey: string, params: ScrapeParams): Promise<ScrapeResult> {
  const raw = (await $fetch<unknown>('/api/connections/firecrawl', {
    method: 'POST',
    body: {
      apiKey,
      url: params.url,
      formats: params.formats,
      onlyMainContent: params.onlyMainContent
    }
  })) as FirecrawlRawData
  return mapFirecrawlResult(raw, params.url)
}

const NOT_A_FEED =
  'Firecrawl is a scraping service — use ctx.data.scrape({ url, provider: "firecrawl" }), not history()/subscribe().'

export const firecrawl: MarketProvider = {
  id: 'firecrawl',
  name: 'Firecrawl',
  description:
    'Web scraping API that turns any page into clean markdown for LLM agents. Add your Firecrawl API key here so widgets can scrape a page with ctx.data.scrape({ url, provider: "firecrawl" }) — the key never leaves the server.',
  requiresKey: true,
  fields: [],
  scopes: ['data'],
  multiAccount: false,
  scrape: (params: ScrapeParams, conn: ProviderConnection | null) => {
    if (!conn) throw new Error('Connect Firecrawl to scrape a page')
    if (!params.url?.trim()) throw new Error('A url is required')
    return runScrape(conn.apiKey, params)
  },
  // Firecrawl is not a candle source; the two market methods exist only to
  // satisfy the provider interface and point the caller at ctx.data.scrape instead.
  fetchHistory: (_params: DataParams): Promise<Candle[]> => {
    throw new Error(NOT_A_FEED)
  },
  subscribe: (_params, _conn, _cb, onError) => {
    onError?.(NOT_A_FEED)
    return () => {}
  }
}
