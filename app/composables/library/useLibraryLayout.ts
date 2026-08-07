// The one responsive rule every tab of the widgets panel obeys.
//
// The panel is drag-resizable between 240px and 960px (see usePanelBehavior). It
// used to switch each item between a list strip and a card cell on that width;
// it no longer does. Every tab renders the SAME dense line (see LibraryRow) at
// every width, so switching tabs never changes how the list is read.
//
// What responds is the COLUMNS: the line's middle metadata column (a widget's
// category, a screen's provenance, a link's endpoints) only appears once the
// panel is wide enough to carry it without squeezing the title — and the title
// is what the list is actually scanned by.

/** Under this the line keeps title + chips + stamp only. */
const META_COLUMN_MIN_WIDTH = 420

export function useLibraryLayout() {
  const { widthFor } = usePanelBehavior()

  const panelWidth = computed(() => widthFor('library'))

  /** Is there room for the line's middle metadata column? */
  const showMeta = computed(() => panelWidth.value >= META_COLUMN_MIN_WIDTH)

  /** Container for a stack of lines. Gapless: each line's own hover tint is what
   *  separates it from its neighbours (see LibraryRow). */
  const listClass = 'flex flex-col'

  return { panelWidth, showMeta, listClass }
}
