// Locally persisted per-post tile spans for the resizable Explore mosaic.
// A user-set span wins; unsized tiles keep the woven-in default rhythm below.
// Purely a viewer preference — never synced.

import { isValidSpanMap, type TileAxis, type TileSpan } from '~/utils/community/tileSpan'

const KEY = 'nexow-explore-tile-spans'
// Bound the map so an endless feed can't grow localStorage forever: oldest
// entries (insertion order) are dropped past the cap.
const MAX_ENTRIES = 500

/** Repeating rhythm of square tile sizes (1×1 small, 2×2 middle, 3×3 big),
 *  woven so no two big tiles land close together and the grid never opens on
 *  one. Small stays the majority so big/middle read as accents, not noise. */
const SPAN_PATTERN: TileAxis[] = [1, 1, 1, 2, 1, 1, 1, 1, 2, 1, 1, 3, 1, 1, 2, 1, 1, 1, 2, 1]

function defaultSpan(index: number): TileSpan {
  const size = SPAN_PATTERN[index % SPAN_PATTERN.length]!
  return { x: size, y: size }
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
