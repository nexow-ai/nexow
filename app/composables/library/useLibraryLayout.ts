// One responsive rule for every tab of the widgets panel.
//
// The panel is drag-resizable between 240px and 960px (see usePanelBehavior), and a
// 320px column and a 900px column want different item shapes: a narrow column reads
// best as a list of strips, a wide one wastes most of its area on whitespace unless
// the items become cards. So each tab renders the SAME LibraryRow either as a `row`
// or as a `tile`, switched purely on the panel's width — no manual toggle to keep in
// sync with the resize handle.
//
// Mirrors ConnectionsCatalog's venueGridCols so the two panels feel like one product.
// Thresholds are picked to keep a tile at roughly 180–220px wide at every column
// count (the panel's own p-2 padding and the grid gaps are already accounted for).

/** Column count → its Tailwind class. Static strings: the JIT can't see computed ones. */
const COLS_CLASS: Record<number, string> = {
  2: 'grid-cols-2',
  3: 'grid-cols-3',
  4: 'grid-cols-4'
}

export function useLibraryLayout() {
  const { widthFor } = usePanelBehavior()

  const panelWidth = computed(() => widthFor('library'))

  const cols = computed(() => {
    const w = panelWidth.value
    if (w >= 880) return 4
    if (w >= 640) return 3
    if (w >= 420) return 2
    return 1
  })

  /** What each item renders as: a list strip, or a card cell in the grid. */
  const layout = computed<'row' | 'tile'>(() => (cols.value > 1 ? 'tile' : 'row'))

  /** Container class for a list of items — a stack when narrow, a grid when wide. */
  const gridClass = computed<string>(() =>
    cols.value > 1
      ? `grid items-stretch gap-2 ${COLS_CLASS[cols.value]}`
      : 'flex flex-col gap-1'
  )

  /** Same, one column narrower: for lists sitting inside the On canvas tree indent. */
  const nestedGridClass = computed<string>(() =>
    cols.value > 1
      ? `grid items-stretch gap-2 ${COLS_CLASS[Math.max(2, cols.value - 1)]}`
      : 'flex flex-col gap-1'
  )

  return { panelWidth, cols, layout, gridClass, nestedGridClass }
}
