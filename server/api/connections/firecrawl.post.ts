// Firecrawl scrape proxy behind ctx.data.scrape(): attaches the user's stored key
// and calls Firecrawl's own fixed API host. Firecrawl's own infrastructure fetches
// the TARGET page — see ../../utils/firecrawl for why this route carries no SSRF
// host-validation machinery (unlike clickhouse.post.ts/custom-api.post.ts, whose
// upstream host IS caller-supplied).
//
// Sits under /api/connections/* — POST, so it's covered by the shared per-IP
// `connection` scope rate limit in server/middleware/0.guard.ts (120/min, same as
// every other keyed-service proxy here) rather than needing one of its own.

import { capFirecrawlContent, firecrawlError, firecrawlTargetUrl, sanitizeFirecrawlFormats, FIRECRAWL_SCRAPE_URL, type FirecrawlScrapeData } from '../../utils/firecrawl'

interface FirecrawlProxyBody {
  apiKey?: string
  url?: string
  formats?: unknown
  onlyMainContent?: unknown
}

interface FirecrawlUpstreamResponse {
  success?: boolean
  data?: FirecrawlScrapeData
  error?: string
}

export default defineEventHandler(async (event) => {
  const body = await readBody<FirecrawlProxyBody>(event)
  const apiKey = (body?.apiKey ?? '').trim()
  if (!apiKey) {
    throw createError({ statusCode: 400, statusMessage: 'A Firecrawl API key is required' })
  }

  let url: string
  try {
    url = firecrawlTargetUrl(body?.url)
  } catch (err) {
    throw createError({ statusCode: 400, statusMessage: (err as Error).message })
  }

  const formats = sanitizeFirecrawlFormats(body?.formats)
  const onlyMainContent = body?.onlyMainContent !== false

  let res: FirecrawlUpstreamResponse
  try {
    res = await $fetch<FirecrawlUpstreamResponse>(FIRECRAWL_SCRAPE_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json'
      },
      body: { url, formats, onlyMainContent }
    })
  } catch (err: unknown) {
    const { statusCode, statusMessage } = firecrawlError(err)
    throw createError({ statusCode, statusMessage })
  }

  if (!res?.success || !res.data) {
    throw createError({ statusCode: 502, statusMessage: res?.error || 'Firecrawl did not return scraped content' })
  }
  return capFirecrawlContent(res.data)
})
