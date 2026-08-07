// Firecrawl scrape proxy helpers: the venue's fixed upstream host, the format
// allow-list, response-size capping, and error mapping. Kept out of app/ (browser)
// code — server/api/connections/firecrawl.post.ts is the ONLY caller.
//
// Why proxy-only: Firecrawl authenticates with a Bearer header on a POST body,
// which the open-HTTP proxy (GET-only, credential headers stripped) cannot carry.
// The upstream host is FIXED (api.firecrawl.dev) — unlike clickhouse.post.ts (a
// user-supplied database endpoint) or custom-api.post.ts (a user-configured base
// URL), there is no caller-chosen HOST here, so this route carries none of their
// SSRF host-validation machinery. Firecrawl's own infrastructure fetches the
// TARGET url; we only ever call Firecrawl's own fixed API with the user's key.

export const FIRECRAWL_SCRAPE_URL = 'https://api.firecrawl.dev/v2/scrape'

const ALLOWED_FORMATS = new Set(['markdown', 'html', 'links'])

/** Reduce a widget-supplied formats list to the allowed set, deduped, defaulting
 *  to ['markdown'] when empty/invalid. Firecrawl's screenshot/json/actions/pdf
 *  formats cost more per call, can return large binary-ish payloads, and are out
 *  of scope for a data primitive a widget renders as text/links. */
export function sanitizeFirecrawlFormats(raw: unknown): string[] {
  const list = Array.isArray(raw) ? raw : []
  const out: string[] = []
  for (const f of list) {
    if (typeof f === 'string' && ALLOWED_FORMATS.has(f) && !out.includes(f)) out.push(f)
  }
  return out.length ? out : ['markdown']
}

/** Validate a widget-supplied target URL. NOT an SSRF boundary — Firecrawl's own
 *  servers make the real request, wherever they choose to reach — this only
 *  rejects malformed input before it costs the user a scrape credit. */
export function firecrawlTargetUrl(raw: unknown): string {
  const input = typeof raw === 'string' ? raw.trim() : ''
  if (!input) throw new Error('A url is required')
  let url: URL
  try {
    url = new URL(input)
  } catch {
    throw new Error('url must be a full URL, e.g. https://example.com/pricing')
  }
  if (url.protocol !== 'https:') throw new Error('Only https URLs can be scraped')
  return url.toString()
}

export interface FirecrawlScrapeData {
  markdown?: string
  html?: string
  links?: string[]
  metadata?: {
    title?: string | string[]
    description?: string | string[]
    url?: string
    sourceURL?: string
    statusCode?: number
  }
}

/** Cap markdown/html/links so one huge page can't blow past the postMessage
 *  bridge and the widget's own memory — same spirit as ClickHouse's MAX_ROWS
 *  clamp in server/utils/clickhouse.ts. */
const MAX_CONTENT_CHARS = 300_000
const MAX_LINKS = 500

export function capFirecrawlContent(data: FirecrawlScrapeData): FirecrawlScrapeData {
  return {
    ...data,
    markdown: typeof data.markdown === 'string' ? data.markdown.slice(0, MAX_CONTENT_CHARS) : data.markdown,
    html: typeof data.html === 'string' ? data.html.slice(0, MAX_CONTENT_CHARS) : data.html,
    links: Array.isArray(data.links) ? data.links.slice(0, MAX_LINKS) : data.links
  }
}

/** Map an upstream Firecrawl failure to a {statusCode, statusMessage}. Firecrawl
 *  returns `{success:false, error}` as the JSON body on most failures (400 bad
 *  params, 401 bad key, 402 payment required, 404, 408 page-load timeout, 429
 *  rate limit, 5xx upstream error). */
export function firecrawlError(err: unknown): { statusCode: number; statusMessage: string } {
  const e = err as { statusCode?: number; status?: number; data?: { error?: string }; message?: string }
  const statusCode = e.statusCode || e.status || 502
  const raw = (e.data?.error || e.message || 'Firecrawl request failed').toString().trim()
  const statusMessage = raw.slice(0, 300)
  return { statusCode, statusMessage }
}
