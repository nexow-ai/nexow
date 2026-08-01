// How big each marketplace card is, remembered per listing.
//
// The catalogue used to be a single-column list, which meant every listing got the
// same amount of room whether it was a four-colour theme swatch or a live widget you
// actually want to look at before buying. On a grid, size is the reader's call:
// shrink the ones you have seen, grow the one you are deciding about.
//
// Purely a viewer preference — local, never synced, and independent of the shelf you
// are on, because a widget you sized up stays sized up when you come back to it.
//
// The DEFAULT is where the mosaic comes from: a listing that has something worth
// looking at (a live widget preview, a cover shot, a layout wireframe) opens wide,
// everything else opens as a compact 1×1. That is what stops a fresh shelf reading
// as a uniform waffle without anybody having to arrange it.

import { isValidSpanMap, type TileSpan } from '~/utils/community/tileSpan'
import type { AssetKind } from '~/marketplace/assetTypes'

const KEY = 'nexow-marketplace-tile-spans'
/** Bound the map: an endlessly paged catalogue must not grow localStorage forever.
 *  Oldest entries (insertion order) go first. */
const MAX_ENTRIES = 400

/** What a listing opens at before anyone resizes it. */
export function defaultAssetSpan(input: {
  kind: AssetKind
  index: number
  hasPreview: boolean
  hasCover: boolean
}): TileSpan {
  // Something to actually LOOK at gets room to be looked at: a running widget or an
  // author's screenshot is the listing's whole pitch.
  if (input.hasPreview || input.hasCover) {
    // Every fourth showcase card goes full-width, so the grid has a rhythm rather
    // than a checkerboard of identical 2×2s.
    return input.index % 7 === 3 ? { x: 3, y: 2 } : { x: 2, y: 2 }
  }
  // Wireframes read fine at half height; a swatch or a spec line needs none.
  if (input.kind === 'screen' || input.kind === 'workspace') return { x: 2, y: 1 }
  return { x: 1, y: 1 }
}

export function useMarketplaceTileSpans() {
  const spans = usePersistedJsonState<Record<string, TileSpan>>(KEY, () => ({}), isValidSpanMap)

  function spanFor(assetId: string, fallback: TileSpan): TileSpan {
    return spans.value[assetId] ?? fallback
  }

  function setSpan(assetId: string, span: TileSpan) {
    // Replace, never mutate: the persistence watch is shallow.
    const next: Record<string, TileSpan> = { ...spans.value, [assetId]: span }
    const keys = Object.keys(next)
    if (keys.length > MAX_ENTRIES) {
      for (const stale of keys.slice(0, keys.length - MAX_ENTRIES)) delete next[stale]
    }
    spans.value = next
  }

  /** Forget every hand-set size, so the shelf goes back to its own rhythm. */
  function resetSpans() {
    spans.value = {}
  }

  const hasCustomSpans = computed(() => Object.keys(spans.value).length > 0)

  return { spans, spanFor, setSpan, resetSpans, hasCustomSpans }
}
