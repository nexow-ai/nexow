// The Discover mosaic's layout: Pinterest-style masonry. Columns of cards with
// varied heights, sized automatically — nobody drags a tile any more.
//
// Two rules keep it calm:
//  - A card's picture box has a FIXED aspect chosen from the post itself (kind, plus a
//    hash of the id so a run of photos doesn't come out all the same height). It never
//    waits for the real image to load, so nothing below it jumps; the media fills the
//    box with object-cover.
//  - Placement is greedy into the shortest column, which is PREFIX-STABLE: a card's
//    column depends only on the cards before it, so a new page appended at the bottom
//    never reshuffles what the reader is already looking at.

import type { CommunityFeedItem } from '~/types/profileFeed'
import { hashString } from '~/utils/community/postVisual'

type AspectPost = Pick<CommunityFeedItem, 'id' | 'kind' | 'body' | 'media' | 'artifact'>

/** Photo boxes rotate through these (width / height). */
const PHOTO_ASPECTS = [4 / 5, 1, 3 / 4] as const

/** Width / height of a card's picture box. */
export function cardAspect(post: AspectPost): number {
  const first = post.media?.[0]
  if (first) {
    if (first.media_type === 'video') return 4 / 5
    return PHOTO_ASPECTS[hashString(post.id) % PHOTO_ASPECTS.length]!
  }
  if (post.kind === 'widget' || post.kind === 'screen' || post.kind === 'workspace') return 4 / 3
  if (post.kind === 'link') {
    const thumb = (post.artifact as { thumbnailUrl?: unknown } | null)?.thumbnailUrl
    return typeof thumb === 'string' && thumb ? 16 / 9 : 1
  }
  // A quote: short ones are square, longer ones get room to breathe.
  const length = (post.body ?? '').replace(/\s+/g, ' ').trim().length
  return length <= 80 ? 1 : 4 / 5
}

/** How tall the caption strip under a picture is, in column widths (~a 180px column). */
export function cardFooterHeight(post: Pick<CommunityFeedItem, 'kind'>): number {
  // Widgets carry a title line above the author line.
  return post.kind === 'widget' || post.kind === 'link' ? 0.36 : 0.24
}

/** A card's estimated height, in column widths — what shortest-column placement weighs. */
export function cardHeight(post: AspectPost): number {
  return 1 / cardAspect(post) + cardFooterHeight(post)
}

/**
 * Deal `items` into `columns` columns, each into whichever column is shortest so far
 * (ties go left). Prefix-stable — see the header. `gap` is in the same units as
 * `heightOf` (column widths).
 */
export function placeColumns<T>(
  items: readonly T[],
  columns: number,
  heightOf: (item: T) => number,
  gap = 0
): T[][] {
  const count = Math.max(1, Math.floor(columns))
  const out: T[][] = Array.from({ length: count }, () => [])
  const heights = new Array<number>(count).fill(0)
  for (const item of items) {
    let target = 0
    for (let i = 1; i < count; i++) {
      if (heights[i]! < heights[target]! - 1e-9) target = i
    }
    out[target]!.push(item)
    heights[target]! += heightOf(item) + gap
  }
  return out
}
