// Locally persisted per-post tile spans for the resizable Explore mosaic.
// A user-set span wins; unsized tiles keep the woven-in feature-tile default
// (a 2×2 every 8 tiles). Purely a viewer preference — never synced.

import { isValidSpanMap, type TileSpan } from '~/utils/community/tileSpan'

const KEY = 'nexow-explore-tile-spans'
// Bound the map so an endless feed can't grow localStorage forever: oldest
// entries (insertion order) are dropped past the cap.
const MAX_ENTRIES = 500

/** A 2×2 feature tile every 8 tiles, offset so the grid doesn't open on one. */
function defaultSpan(index: number): TileSpan {
  return index % 8 === 4 ? { x: 2, y: 2 } : { x: 1, y: 1 }
}

export function useExploreTileSpans() {
  const spans = usePersistedJsonState<Record<string, TileSpan>>(KEY, () => ({}), isValidSpanMap)

  function spanFor(postId: string, index: number): TileSpan {
    return spans.value[postId] ?? defaultSpan(index)
  }

  function setSpan(postId: string, span: TileSpan) {
    // Replace (never mutate): the persistence watch is shallow.
    const next: Record<string, TileSpan> = { ...spans.value, [postId]: span }
    const keys = Object.keys(next)
    if (keys.length > MAX_ENTRIES) {
      for (const stale of keys.slice(0, keys.length - MAX_ENTRIES)) delete next[stale]
    }
    spans.value = next
  }

  return { spans, spanFor, setSpan }
}
