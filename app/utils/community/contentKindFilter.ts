// Client-side content-kind filters for the Discover mosaic / feed list.
// Empty selection = show everything. Non-empty = OR match across selected kinds.
// Images also match text-only posts (rendered as quote tiles in Explore).

import type { CommunityFeedItem } from '~/types/profileFeed'
import type { TileSpan } from '~/utils/community/tileSpan'

export const CONTENT_KIND_FILTERS = ['widget', 'bot', 'agent', 'video', 'image'] as const

export type ContentKindFilter = (typeof CONTENT_KIND_FILTERS)[number]

export function isContentKindFilter(value: unknown): value is ContentKindFilter {
  return typeof value === 'string' && (CONTENT_KIND_FILTERS as readonly string[]).includes(value)
}

export function isContentKindFilterList(value: unknown): value is ContentKindFilter[] {
  return Array.isArray(value) && value.every(isContentKindFilter)
}

/** Does this post match a single content-kind chip? */
export function matchesContentKind(item: CommunityFeedItem, kind: ContentKindFilter): boolean {
  switch (kind) {
    case 'widget':
      return item.kind === 'widget'
    case 'bot':
      return item.kind === 'bot'
    case 'agent':
      return item.kind === 'agent'
    case 'video':
      return item.media.some((m) => m.media_type === 'video')
    case 'image':
      // Images chip also surfaces text posts as quote-style "text images".
      if (item.media.some((m) => m.media_type === 'image')) return true
      return item.kind === 'text' && !item.media.length
    default:
      return false
  }
}

/** Empty `kinds` keeps every post; otherwise keep posts matching any selected kind. */
export function filterByContentKinds(
  items: CommunityFeedItem[],
  kinds: readonly ContentKindFilter[]
): CommunityFeedItem[] {
  if (!kinds.length) return items
  return items.filter((item) => kinds.some((kind) => matchesContentKind(item, kind)))
}

/** Rough character budget for a quote tile, scaled by how many grid cells it owns. */
export function quoteMaxChars(span: TileSpan): number {
  return Math.max(24, span.x * span.y * 48)
}

/**
 * Shorter copy → larger type. Long copy shrinks so it still fits; anything past
 * the budget is cut with an ellipsis.
 */
export function quoteDisplay(
  body: string | null | undefined,
  maxChars: number
): { text: string; fontClass: string } {
  const raw = (body ?? '').replace(/\s+/g, ' ').trim()
  if (!raw) return { text: '', fontClass: 'text-sm leading-5' }

  const truncated = raw.length > maxChars
    ? `${raw.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`
    : raw

  const len = raw.length
  let fontClass: string
  if (len <= 18) fontClass = 'text-2xl leading-8'
  else if (len <= 40) fontClass = 'text-xl leading-7'
  else if (len <= 80) fontClass = 'text-base leading-6'
  else if (len <= 140) fontClass = 'text-sm leading-5'
  else fontClass = 'text-xs leading-4'

  return { text: truncated, fontClass }
}
