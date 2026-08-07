// Locally persisted per-post tile spans for the resizable Explore mosaic.
// A user-set span wins; unsized tiles keep the woven-in default rhythm below.
// Purely a viewer preference — never synced.

import { isValidSpanMap, type TileSpan } from '~/utils/community/tileSpan'

const KEY = 'nexow-explore-tile-spans'
// Bound the map so an endless feed can't grow localStorage forever: oldest
// entries (insertion order) are dropped past the cap.
const MAX_ENTRIES = 500

/** Repeating rhythm of mixed tile sizes (squares + rectangles). Small 1×1 stays
 *  the majority so larger / wider / taller tiles read as accents; dense packing
 *  fills gaps between the non-square spans. */
const SPAN_PATTERN: TileSpan[] = [
  { x: 1, y: 1 },
  { x: 1, y: 1 },
  { x: 2, y: 1 },
  { x: 1, y: 2 },
  { x: 1, y: 1 },
  { x: 2, y: 2 },
  { x: 1, y: 1 },
  { x: 1, y: 3 },
  { x: 2, y: 1 },
  { x: 1, y: 1 },
  { x: 3, y: 2 },
  { x: 1, y: 1 },
  { x: 2, y: 3 },
  { x: 1, y: 1 },
  { x: 1, y: 2 },
  { x: 3, y: 3 },
  { x: 1, y: 1 },
  { x: 2, y: 2 },
  { x: 1, y: 1 },
  { x: 2, y: 1 }
]

function defaultSpan(index: number): TileSpan {
  return SPAN_PATTERN[index % SPAN_PATTERN.length]!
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
