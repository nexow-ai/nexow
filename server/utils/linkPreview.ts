// Link preview resolution for saved board items (kind='link'). Turns a URL
// shared from TikTok/Instagram/YouTube/anywhere into a title + thumbnail +
// author snapshot, server-side.
//
// Server-side for three reasons: oEmbed endpoints send no CORS headers, HTML
// scraping from the browser is impossible cross-origin, and the URL comes from
// outside — it must pass the same SSRF gate as the web-embed service
// (normalizeWebEmbedUrl: https only, no credentials, no custom ports, no
// private/loopback hosts).
//
// Failure is NEVER fatal here: a page that blocks unfurlers (Instagram usually
// does) still yields { url, provider } so the save always goes through. Only an
// invalid or blocked URL throws.

import { fetchGuarded, normalizeWebEmbedUrl } from './webEmbeds'
import { detectLinkProviderId } from '~/utils/community/linkProviders'

export interface LinkPreview {
  url: string
  provider: string
  canonicalUrl?: string
  title?: string
  description?: string
  thumbnailUrl?: string
  authorName?: string
  siteName?: string
  /** The page's own favicon. Known platforms render their brand mark from the
   *  registry; this is the logo for everything else. */
  iconUrl?: string
}

const OEMBED_TIMEOUT_MS = 6000
const PAGE_TIMEOUT_MS = 8000
/** og: tags live in <head>; 256 KB is far past it on every real page. */
const MAX_PAGE_BYTES = 256_000
const MAX_FIELD = 300

// Identify honestly. Unfurler traffic is what these endpoints expect, and a
// forged browser UA is what gets an IP blocked.
const USER_AGENT = 'Mozilla/5.0 (compatible; NexowBot/1.0; +https://nexow.ai)'

// Keyless oEmbed endpoints only. Instagram/Facebook oEmbed has required a
// Facebook app access token since 2020, so those fall through to og: scraping
// (which Instagram frequently blocks — the tile degrades to a URL card).
const OEMBED_ENDPOINTS: Record<string, string> = {
  youtube: 'https://www.youtube.com/oembed',
  tiktok: 'https://www.tiktok.com/oembed',
  vimeo: 'https://vimeo.com/api/oembed.json',
  spotify: 'https://open.spotify.com/oembed',
  soundcloud: 'https://soundcloud.com/oembed',
  reddit: 'https://www.reddit.com/oembed'
}

function timeoutSignal(ms: number): AbortSignal | undefined {
  return typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
    ? AbortSignal.timeout(ms)
    : undefined
}

/** Host → provider id, from the SHARED registry the cards render with — the
 *  snapshot we store here is read back by linkProviderMark/linkProviderLabel, so
 *  both ends have to be looking at the same table. */
export function detectLinkProvider(url: string): string {
  return detectLinkProviderId(url)
}

function field(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim().replace(/\s+/g, ' ').slice(0, MAX_FIELD)
  return trimmed || undefined
}

/** Any URL that came out of a scraped page (og:image, og:url) is
 *  attacker-controlled input we would go on to render, so it runs the same host
 *  gate as the shared URL itself. */
function safePublicUrl(value: unknown): string | undefined {
  const raw = field(value)
  if (!raw) return undefined
  try {
    return normalizeWebEmbedUrl(raw).toString()
  } catch {
    return undefined
  }
}

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  '#39': "'",
  '#x27': "'",
  '#x2F': '/',
  '#47': '/'
}

export function decodeHtmlEntities(value: string): string {
  return value.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (match, entity: string) => {
    const direct = ENTITIES[entity] ?? ENTITIES[entity.toLowerCase()]
    if (direct) return direct
    const numeric = /^#x([0-9a-f]+)$/i.exec(entity) ?? /^#(\d+)$/.exec(entity)
    if (!numeric) return match
    const code = entity.toLowerCase().startsWith('#x')
      ? Number.parseInt(numeric[1]!, 16)
      : Number.parseInt(numeric[1]!, 10)
    return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match
  })
}

/** Read one <meta> content by property/name, in either attribute order. */
function metaContent(html: string, key: string): string | undefined {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const patterns = [
    new RegExp(`<meta[^>]+(?:property|name)=["']${escaped}["'][^>]*content=["']([^"']*)["']`, 'i'),
    new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]*(?:property|name)=["']${escaped}["']`, 'i')
  ]
  for (const pattern of patterns) {
    const match = pattern.exec(html)
    const value = field(match?.[1] ? decodeHtmlEntities(match[1]) : undefined)
    if (value) return value
  }
  return undefined
}

/** Resolve a scraped href against the page it came from — favicons are almost
 *  always declared relative ("/favicon.ico", "../icon.png"). */
function absoluteUrl(href: string | undefined, base?: string): string | undefined {
  if (!href) return undefined
  try {
    return new URL(href, base).toString()
  } catch {
    return undefined
  }
}

/** The page's declared favicon. `rel` is messy in the wild ("shortcut icon",
 *  "ICON", "apple-touch-icon precomposed") and attribute order is not promised,
 *  so match whole <link> tags and read both attributes off each one. The Apple
 *  touch icon wins when present: it is a real logo at a real size, where
 *  /favicon.ico is often a 16px smudge. */
function parseIconHref(head: string): string | undefined {
  let best: { rank: number, href: string } | null = null
  for (const tag of head.match(/<link\b[^>]*>/gi) ?? []) {
    const rel = /\brel\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1]?.toLowerCase() ?? ''
    const href = /\bhref\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1]
    if (!href) continue
    const tokens = new Set(rel.split(/\s+/).filter(Boolean))
    const rank = tokens.has('apple-touch-icon') || tokens.has('apple-touch-icon-precomposed')
      ? 2
      : tokens.has('icon') ? 1 : 0
    if (!rank || (best && rank <= best.rank)) continue
    best = { rank, href: decodeHtmlEntities(href) }
  }
  return best?.href
}

/** Pull the Open Graph / Twitter card fields out of a fetched page. Exported
 *  for tests — the parsing, not the fetching, is where this can go wrong.
 *  `baseUrl` is the page's own URL, needed to make relative icon hrefs absolute. */
export function parseHtmlPreview(html: string, baseUrl?: string): Omit<LinkPreview, 'url' | 'provider'> {
  const head = html.slice(0, MAX_PAGE_BYTES)
  const titleTag = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(head)
  const title =
    metaContent(head, 'og:title') ??
    metaContent(head, 'twitter:title') ??
    field(titleTag?.[1] ? decodeHtmlEntities(titleTag[1]) : undefined)
  const description = metaContent(head, 'og:description') ?? metaContent(head, 'twitter:description')
  const thumbnailUrl = safePublicUrl(
    metaContent(head, 'og:image:secure_url') ??
    metaContent(head, 'og:image') ??
    metaContent(head, 'twitter:image')
  )
  const siteName = metaContent(head, 'og:site_name')
  const authorName = metaContent(head, 'article:author') ?? metaContent(head, 'twitter:creator')
  const canonicalUrl = metaContent(head, 'og:url')
  // Same gate as every other scraped URL: it ends up as an <img src> on our page.
  const iconUrl = safePublicUrl(absoluteUrl(parseIconHref(head), baseUrl))

  return {
    ...(title ? { title } : {}),
    ...(description ? { description } : {}),
    ...(thumbnailUrl ? { thumbnailUrl } : {}),
    ...(siteName ? { siteName } : {}),
    ...(authorName ? { authorName } : {}),
    ...(iconUrl ? { iconUrl } : {}),
    ...(canonicalUrl ? { canonicalUrl } : {})
  }
}

async function readCapped(res: Response, maxBytes: number): Promise<string> {
  if (!res.body) return (await res.text()).slice(0, maxBytes)
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  while (total < maxBytes) {
    const { value, done } = await reader.read()
    if (done) break
    if (!value) continue
    chunks.push(value)
    total += value.byteLength
  }
  // Stop the transfer as soon as we have the head — no reason to pull an entire
  // page down for six meta tags.
  await reader.cancel().catch(() => undefined)
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder().decode(bytes)
}

async function fetchOembed(endpoint: string, target: string): Promise<Omit<LinkPreview, 'url' | 'provider'> | null> {
  const query = `${endpoint}?url=${encodeURIComponent(target)}&format=json`
  const res = await fetch(query, {
    redirect: 'follow',
    signal: timeoutSignal(OEMBED_TIMEOUT_MS),
    headers: { accept: 'application/json', 'user-agent': USER_AGENT }
  })
  if (!res.ok) return null
  const data = (await res.json().catch(() => null)) as Record<string, unknown> | null
  if (!data) return null
  const title = field(data.title)
  const authorName = field(data.author_name)
  const thumbnailUrl = safePublicUrl(data.thumbnail_url)
  if (!title && !thumbnailUrl && !authorName) return null
  return {
    ...(title ? { title } : {}),
    ...(authorName ? { authorName } : {}),
    ...(thumbnailUrl ? { thumbnailUrl } : {}),
    ...(field(data.provider_name) ? { siteName: field(data.provider_name)! } : {})
  }
}

async function fetchPagePreview(target: string): Promise<{ preview: Omit<LinkPreview, 'url' | 'provider'>, finalUrl: string } | null> {
  // fetchGuarded, NOT `redirect: 'follow'`. normalizeWebEmbedUrl gates the URL we
  // were GIVEN; with follow, nothing looks at where it goes. A public HTTPS page
  // that 302s to an RFC1918 / link-local / loopback address was fetched, and this
  // function hands the body's <title>, og:description and og:image back to the
  // caller — turning a saved link into a reader for anything reachable from the
  // deployment's egress. fetchGuarded re-runs the private-host gate on every hop,
  // which is the same reason the web-embed service already uses it.
  const { res, finalUrl } = await fetchGuarded(new URL(target), {
    signal: timeoutSignal(PAGE_TIMEOUT_MS),
    headers: {
      accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1',
      'accept-language': 'en;q=0.9,*;q=0.5',
      'user-agent': USER_AGENT
    }
  })
  if (!res.ok) return null
  const contentType = res.headers.get('content-type') || ''
  if (contentType && !/text\/html|application\/xhtml\+xml/i.test(contentType)) return null
  return { preview: parseHtmlPreview(await readCapped(res, MAX_PAGE_BYTES), finalUrl), finalUrl }
}

/**
 * Resolve a shared URL into a preview snapshot.
 *
 * Throws only when the URL itself is unusable (not https, private host, …) —
 * every metadata failure degrades to the bare `{ url, provider }` record so the
 * save path never depends on a third party being cooperative.
 */
export async function resolveLinkPreview(rawUrl: unknown): Promise<LinkPreview> {
  const url = normalizeWebEmbedUrl(rawUrl).toString()
  const provider = detectLinkProvider(url)
  const base: LinkPreview = { url, provider }

  const endpoint = OEMBED_ENDPOINTS[provider]
  if (endpoint) {
    const oembed = await fetchOembed(endpoint, url).catch(() => null)
    // oEmbed answers with the real title and a hosted thumbnail — no scrape
    // needed when it works.
    if (oembed) return { ...base, ...oembed }
  }

  const page = await fetchPagePreview(url).catch(() => null)
  if (!page) return base

  // Short links (vm.tiktok.com, pin.it, t.co) only reveal their true source
  // after redirects — re-detect from where we actually landed.
  const finalProvider = detectLinkProvider(page.finalUrl)
  const resolvedProvider = finalProvider === 'web' ? provider : finalProvider
  // og:url is scraped input like everything else — it must survive the same gate
  // before it becomes a link we render.
  const canonicalUrl = safePublicUrl(page.preview.canonicalUrl)
    ?? (page.finalUrl !== url ? safePublicUrl(page.finalUrl) : undefined)

  // The share sheet hands out short links, and oEmbed endpoints want the
  // canonical URL — TikTok's rejects the vm.tiktok.com form outright, which is
  // exactly the link you get when sharing from the app. Now that redirects have
  // resolved, ask again with the real URL: oEmbed's caption + creator + hosted
  // thumbnail beat whatever og: tags survived, so it wins the merge.
  const retryEndpoint = OEMBED_ENDPOINTS[resolvedProvider]
  const retryTarget = canonicalUrl && canonicalUrl !== url ? canonicalUrl : null
  const retried = retryEndpoint && retryTarget
    ? await fetchOembed(retryEndpoint, retryTarget).catch(() => null)
    : null

  // Plenty of sites serve /favicon.ico without ever declaring it. Guessing it
  // costs nothing here (we don't fetch it) and the card drops the image on a
  // load error, so a wrong guess degrades to the generic glyph.
  const iconUrl = page.preview.iconUrl ?? safePublicUrl(absoluteUrl('/favicon.ico', page.finalUrl))

  return {
    ...base,
    provider: resolvedProvider,
    ...page.preview,
    ...(iconUrl ? { iconUrl } : {}),
    ...(canonicalUrl ? { canonicalUrl } : {}),
    ...(retried ?? {})
  }
}
