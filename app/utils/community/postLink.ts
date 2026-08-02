// Link posts (kind='link'): the artifact is a preview snapshot of a shared URL —
// WhatsApp-style card. Written once at compose time by /api/boards/resolve-link
// (server-side unfurl behind the SSRF gate, see server/utils/linkPreview.ts) and
// only ever read back here; rendering never refetches the third-party page.

/** Longest sane display string per field — the unfurler caps at 300 already,
 *  this guards rows written by anything else. */
const MAX_FIELD = 300

export interface PostLinkArtifact {
  kind: 'link'
  /** The shared URL as posted (https — the unfurl gate refuses anything else). */
  url: string
  /** Detected source: 'youtube' | 'x' | … | 'web'. */
  provider: string
  title?: string
  description?: string
  thumbnailUrl?: string
  siteName?: string
  authorName?: string
  /** The site's own favicon, scraped with the rest of the snapshot. Known
   *  platforms draw their brand mark from the registry instead; this is what
   *  gives an ordinary web link a logo of its own. */
  iconUrl?: string
  /** The URL after redirects (short links resolve here). */
  canonicalUrl?: string
}

function text(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim().slice(0, MAX_FIELD)
  return trimmed || undefined
}

/** Only https URLs come back out of a stored artifact: the row is jsonb anyone's
 *  client could have written, and an http/javascript:/data: value would be mixed
 *  content or an injection vector on every feed that renders it. */
function httpsUrl(value: unknown): string | undefined {
  const raw = text(value)
  if (!raw) return undefined
  try {
    const url = new URL(raw)
    return url.protocol === 'https:' ? url.toString() : undefined
  } catch {
    return undefined
  }
}

/** Parse a post's link artifact (jsonb). Null when the shape (or the URL) is
 *  unusable — the post then renders as its plain body, links still clickable. */
export function parsePostLinkArtifact(value: unknown): PostLinkArtifact | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const a = value as Record<string, unknown>
  const url = httpsUrl(a.url)
  if (a.kind !== 'link' || !url) return null
  const thumbnailUrl = httpsUrl(a.thumbnailUrl)
  const canonicalUrl = httpsUrl(a.canonicalUrl)
  return {
    kind: 'link',
    url,
    provider: text(a.provider) ?? 'web',
    ...(text(a.title) ? { title: text(a.title)! } : {}),
    ...(text(a.description) ? { description: text(a.description)! } : {}),
    ...(thumbnailUrl ? { thumbnailUrl } : {}),
    ...(text(a.siteName) ? { siteName: text(a.siteName)! } : {}),
    ...(text(a.authorName) ? { authorName: text(a.authorName)! } : {}),
    ...(httpsUrl(a.iconUrl) ? { iconUrl: httpsUrl(a.iconUrl)! } : {}),
    ...(canonicalUrl ? { canonicalUrl } : {})
  }
}

/** "investir.ch" — the byline under the card title. */
export function linkArtifactDomain(artifact: Pick<PostLinkArtifact, 'url' | 'canonicalUrl'>): string {
  try {
    return new URL(artifact.canonicalUrl ?? artifact.url).hostname.replace(/^www\./, '')
  } catch {
    return ''
  }
}
