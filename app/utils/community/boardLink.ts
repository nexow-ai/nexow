// Saved-link board items: parse the stored preview snapshot and describe its
// source. The snapshot is written once by /api/boards/resolve-link (see
// server/utils/linkPreview.ts) and only ever read back — nothing here refetches
// the third-party page.

import type { Json } from '~/types/database.types'
import type { BoardLinkMeta } from '~/types/boards'

/** Longest sane display string for a snapshot field — the DB caps the whole
 *  `meta` blob, this keeps one runaway field from eating the cap. */
const MAX_FIELD = 300

// Only lucide is bundled (@iconify-json/lucide), so brands without a lucide
// glyph borrow the closest neutral one rather than pulling the Iconify API in.
const PROVIDER_ICONS: Record<string, string> = {
  youtube: 'i-lucide-youtube',
  tiktok: 'i-lucide-music',
  instagram: 'i-lucide-instagram',
  x: 'i-lucide-twitter',
  facebook: 'i-lucide-facebook',
  threads: 'i-lucide-at-sign',
  linkedin: 'i-lucide-linkedin',
  twitch: 'i-lucide-twitch',
  github: 'i-lucide-github',
  reddit: 'i-lucide-message-circle',
  pinterest: 'i-lucide-image',
  vimeo: 'i-lucide-video',
  spotify: 'i-lucide-music',
  soundcloud: 'i-lucide-music'
}

const PROVIDER_LABELS: Record<string, string> = {
  youtube: 'YouTube',
  tiktok: 'TikTok',
  instagram: 'Instagram',
  x: 'X',
  facebook: 'Facebook',
  threads: 'Threads',
  linkedin: 'LinkedIn',
  twitch: 'Twitch',
  github: 'GitHub',
  reddit: 'Reddit',
  pinterest: 'Pinterest',
  vimeo: 'Vimeo',
  spotify: 'Spotify',
  soundcloud: 'SoundCloud'
}

function text(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim().slice(0, MAX_FIELD)
  return trimmed || undefined
}

/** Only https images render: an http thumbnail is mixed content on our page and
 *  a javascript:/data: one is an injection vector straight out of a scraped
 *  page. Dropping it degrades to the placeholder tile. */
function safeImageUrl(value: unknown): string | undefined {
  const raw = text(value)
  if (!raw) return undefined
  try {
    return new URL(raw).protocol === 'https:' ? raw : undefined
  } catch {
    return undefined
  }
}

function safeLinkUrl(value: unknown): string | undefined {
  const raw = text(value)
  if (!raw) return undefined
  try {
    return new URL(raw).protocol === 'https:' ? raw : undefined
  } catch {
    return undefined
  }
}

/** Parse a stored `meta` blob into a link snapshot. Returns null for anything
 *  that isn't a usable object — a link tile renders fine from `url` alone. */
export function parseBoardLinkMeta(value: Json | null | undefined): BoardLinkMeta | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>
  return {
    provider: text(raw.provider) ?? 'web',
    ...(text(raw.title) ? { title: text(raw.title)! } : {}),
    ...(text(raw.description) ? { description: text(raw.description)! } : {}),
    ...(safeImageUrl(raw.thumbnailUrl) ? { thumbnailUrl: safeImageUrl(raw.thumbnailUrl)! } : {}),
    ...(text(raw.authorName) ? { authorName: text(raw.authorName)! } : {}),
    ...(text(raw.siteName) ? { siteName: text(raw.siteName)! } : {}),
    ...(safeLinkUrl(raw.canonicalUrl) ? { canonicalUrl: safeLinkUrl(raw.canonicalUrl)! } : {})
  }
}

export function linkProviderIcon(provider: string | undefined): string {
  return PROVIDER_ICONS[provider ?? ''] ?? 'i-lucide-link'
}

/** Display name for the source: the known brand, else the site's own name, else
 *  the bare hostname. */
export function linkProviderLabel(provider: string | undefined, url: string, siteName?: string): string {
  const known = PROVIDER_LABELS[provider ?? '']
  if (known) return known
  if (siteName) return siteName
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return provider || 'Link'
  }
}

/** Tile caption: the resolved title, or a readable slice of the URL when the
 *  source refused to hand one over (Instagram often does). */
export function linkDisplayTitle(url: string, meta: BoardLinkMeta | null): string {
  if (meta?.title) return meta.title
  try {
    const parsed = new URL(url)
    const path = parsed.pathname.replace(/\/+$/, '')
    return path && path !== '/' ? `${parsed.hostname.replace(/^www\./, '')}${path}` : parsed.hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}

/** First http(s) URL inside shared text. Android share sheets frequently send
 *  the link inside `text` ("Check this out https://…") and leave `url` empty. */
export function firstUrlIn(value: string | null | undefined): string | null {
  if (!value) return null
  const match = value.match(/https?:\/\/[^\s<>"']+/i)
  if (!match) return null
  return match[0].replace(/[.,;:!?)\]]+$/, '')
}
