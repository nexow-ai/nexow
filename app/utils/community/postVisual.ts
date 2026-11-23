// How a post LOOKS when it has to be summarised in a small square — a trending
// card, a mosaic tile: its best cover picture, a one-line title, and (for text
// posts with no picture) a palette of its own, so a grid of quotes doesn't read as
// one repeated gradient.

import type { CommunityFeedItem } from '~/types/profileFeed'
import { parsePostLinkArtifact } from '~/utils/community/postLink'
import { parseWidgetArtifact } from '~/utils/community/widgetArtifact'
import { listingPicture } from '~/marketplace/assetTypes'
import { mediaPosterUrl } from '~/utils/community/postVideoPoster'

export interface PostCover {
  kind: 'image' | 'video' | 'none'
  url: string | null
}

type VisualPost = Pick<CommunityFeedItem, 'id' | 'kind' | 'body' | 'artifact' | 'media'>

/** The picture that best stands for the post. */
export function postCover(post: VisualPost): PostCover {
  const media = post.media?.[0]
  if (media?.url) {
    // A video with a stored still is summarised by the still: a small JPEG paints at
    // once, where a <video> tile waits on the network for a frame.
    const poster = mediaPosterUrl(media)
    if (poster) return { kind: 'image', url: poster }
    return { kind: media.media_type === 'video' ? 'video' : 'image', url: media.url }
  }
  if (post.kind === 'widget') {
    const thumb = parseWidgetArtifact(post.artifact)?.thumbnail
    if (typeof thumb === 'string' && thumb) return { kind: 'image', url: thumb }
  }
  if (post.kind === 'link') {
    const thumb = parsePostLinkArtifact(post.artifact)?.thumbnailUrl
    if (thumb) return { kind: 'image', url: thumb }
  }
  // A screen / workspace listing: the picture its publisher shipped (migration 0213).
  if (post.kind === 'screen' || post.kind === 'workspace') {
    const thumb = listingPicture((post.artifact as { thumbnail?: unknown } | null)?.thumbnail)
    if (thumb) return { kind: 'image', url: thumb }
  }
  return { kind: 'none', url: null }
}

/** A widget post's own app icon (the square its owner picked), or null. */
export function postIcon(post: Pick<CommunityFeedItem, 'kind' | 'artifact'>): string | null {
  if (post.kind !== 'widget') return null
  return parseWidgetArtifact(post.artifact)?.icon?.url ?? null
}

/** A one-line name for the post: the widget/link title, else the opening words. */
export function postTitle(post: VisualPost, max = 60): string {
  if (post.kind === 'widget') {
    const title = parseWidgetArtifact(post.artifact)?.title
    if (title) return title
  }
  if (post.kind === 'link') {
    const title = parsePostLinkArtifact(post.artifact)?.title
    if (title) return title
  }
  const body = (post.body ?? '').replace(/\s+/g, ' ').trim()
  return body.length > max ? `${body.slice(0, max - 1)}…` : body
}

/**
 * Six curated gradients for picture-less posts, chosen by hashing the post id so a
 * post keeps its colour across renders and devices. Each is a pair of oklch stops
 * that hold up on both a light and a dark panel (mid lightness, moderate chroma).
 */
export const TEXT_TILE_PALETTES: ReadonlyArray<readonly [string, string]> = [
  ['oklch(0.62 0.17 285)', 'oklch(0.55 0.19 330)'], // violet → magenta
  ['oklch(0.66 0.14 200)', 'oklch(0.56 0.15 250)'], // cyan → blue
  ['oklch(0.72 0.15 75)', 'oklch(0.62 0.19 35)'], // amber → coral
  ['oklch(0.66 0.15 160)', 'oklch(0.58 0.13 200)'], // mint → teal
  ['oklch(0.63 0.2 15)', 'oklch(0.55 0.19 340)'], // rose → berry
  ['oklch(0.6 0.12 260)', 'oklch(0.45 0.1 280)'] // slate indigo
]

export function hashString(value: string): number {
  let h = 2166136261
  for (let i = 0; i < value.length; i++) {
    h ^= value.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

/** The CSS background for a picture-less post, optionally tinted by its author's
 *  accent colour (blended into the first stop). */
export function textTileBackground(postId: string, accent?: string | null): string {
  const [a, b] = TEXT_TILE_PALETTES[hashString(postId) % TEXT_TILE_PALETTES.length]!
  const from = accent ? `color-mix(in oklch, ${a} 70%, ${accent})` : a
  return `linear-gradient(135deg, ${from}, ${b})`
}

/**
 * Shorter copy → larger type, judged by what the tile will actually SHOW per grid
 * cell (the truncated text over the tile's area) — not by the post's raw length,
 * which made a long post's 48-character excerpt on a big tile tiny, and a short
 * post on a 1×1 tile too big to fit. Anything past the budget ends in an ellipsis.
 */
export function quoteDisplay(
  body: string | null | undefined,
  maxChars: number,
  cells = 4
): { text: string; fontClass: string } {
  const raw = (body ?? '').replace(/\s+/g, ' ').trim()
  if (!raw) return { text: '', fontClass: 'text-sm leading-5' }

  const truncated = raw.length > maxChars
    ? `${raw.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`
    : raw

  const area = Math.max(1, cells)
  const perCell = truncated.length / area
  let fontClass: string
  if (area >= 4) {
    if (perCell <= 8) fontClass = 'text-2xl leading-8'
    else if (perCell <= 14) fontClass = 'text-xl leading-7'
    else if (perCell <= 22) fontClass = 'text-base leading-6'
    else if (perCell <= 32) fontClass = 'text-sm leading-5'
    else fontClass = 'text-xs leading-4'
  } else {
    if (perCell <= 8) fontClass = 'text-xl leading-7'
    else if (perCell <= 14) fontClass = 'text-base leading-6'
    else if (perCell <= 22) fontClass = 'text-sm leading-5'
    else fontClass = 'text-xs leading-4'
  }

  return { text: truncated, fontClass }
}
