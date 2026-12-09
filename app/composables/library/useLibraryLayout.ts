// The one responsive rule every tab of the widgets panel obeys.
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
//
// A tile without a capture is a short glyph strip, not an 80px empty frame (see
// LibraryRow) — that is what makes a wide panel of uncaptured widgets still a
// library, rather than six grey boxes.

/** Column count → its Tailwind class. Static strings: the JIT can't see computed ones. */
const COLS_CLASS: Record<number, string> = {
  1: 'grid-cols-1',
  2: 'grid-cols-2',
  3: 'grid-cols-3',
  4: 'grid-cols-4'
}

/** First width that fits two cards, and the line's middle metadata column. */
const TILE_MIN_WIDTH = 420

/** Widgets themselves (the Library and On canvas tabs) are PHONE cards at every width
 *  — the 9:16 card of Discover, the Store and the profile (main.css → "Phone cards").
 *  Two columns in the slimmest panel, then one more per ~150px. */
const PHONE_COLS_CLASS: Record<number, string> = {
  2: 'grid-cols-2',
  3: 'grid-cols-3',
  4: 'grid-cols-4',
  5: 'grid-cols-5',
  6: 'grid-cols-6',
  7: 'grid-cols-7',
  8: 'grid-cols-8'
}
/** The side panel stops at six; maximized (or as a page) it is wider. */
const PANEL_MAX_PHONE_COLS = 6
const PAGE_MAX_PHONE_COLS = 8
const PHONE_CARD_PX = 140
const PHONE_GAP_PX = 8
/** The panel's own horizontal padding (p-2 on both sides). */
const PANEL_PAD_PX = 16

export function useLibraryLayout() {
  const { widthFor } = usePanelBehavior()
  // As the /widgets page the width is the page's, not the side panel's.
  const panelPage = usePanelPage()

  // …and maximized or dragged wide it is the room the body really has (the tab list
  // takes a column of its own), not the width stored for the side panel.
  const bodyWidth = usePanelBodyWidth()
  const wide = useIsPanelWide()

  const panelWidth = computed(() => {
    if (panelPage.page && panelPage.width.value > 0) return panelPage.width.value
    return bodyWidth.value > 0 ? bodyWidth.value : widthFor('library')
  })

  const cols = computed(() => {
    const w = panelWidth.value
    if (w >= 880) return 4
    if (w >= 640) return 3
    if (w >= TILE_MIN_WIDTH) return 2
    return 1
  })

  /** What each item renders as: a list strip, or a card cell in the grid. */
  const layout = computed<'row' | 'tile'>(() => (cols.value > 1 ? 'tile' : 'row'))

  /** Container for a list of items — a stack when narrow, a grid when wide. */
  const gridClass = computed<string>(() =>
    cols.value > 1
      ? `grid items-stretch gap-2 ${COLS_CLASS[cols.value]}`
      : 'flex flex-col'
  )

  /** Screens and workspaces are picture cards (LibraryScreenCard) in the device's shape:
   *  landscape on a desktop, portrait on a phone, where the pictures are the phone's own
   *  stacked layout. */
  const { isPhone } = usePhoneLayout()
  const screenShape = computed<'landscape' | 'portrait'>(() => (isPhone.value ? 'portrait' : 'landscape'))

  /** Room for the line's middle metadata column — same threshold as the card grid,
   *  so a wide panel's cards carry the category / provenance a slim list drops. */
  const showMeta = computed(() => panelWidth.value >= TILE_MIN_WIDTH)

  /** Columns of phone cards: as many ~140px cards as fit, never fewer than two. */
  const phoneCols = computed(() => {
    const room = panelWidth.value - PANEL_PAD_PX + PHONE_GAP_PX
    const max = panelPage.page || wide.value ? PAGE_MAX_PHONE_COLS : PANEL_MAX_PHONE_COLS
    return Math.min(max, Math.max(2, Math.floor(room / (PHONE_CARD_PX + PHONE_GAP_PX))))
  })

  /** Container for a list of widgets: a grid of phone cards at every panel width. */
  const phoneGridClass = computed<string>(() => `grid items-start gap-2 ${PHONE_COLS_CLASS[phoneCols.value]}`)

  /** Container for a list of screen / workspace cards: landscape cards one column in a slim
   *  panel and the same steps as `cols` after; portrait cards in the phone-card grid. */
  const screenGridClass = computed<string>(() =>
    isPhone.value ? phoneGridClass.value : `grid items-start gap-2 ${COLS_CLASS[cols.value]}`
  )

  return { panelWidth, cols, layout, gridClass, screenGridClass, screenShape, showMeta, phoneCols, phoneGridClass }
}
