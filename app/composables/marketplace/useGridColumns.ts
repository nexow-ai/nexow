// How many columns a card grid gets, from the width it actually has.
//
// A CSS `repeat(auto-fill, minmax(…))` would size the grid on its own, but the span
// grid needs the COUNT in JavaScript too: a tile may not span more tracks than exist
// (a 3-wide card in a 2-column grid overflows its row), and the resize grip clamps
// against the same number. So the count is measured once, here, and both the CSS and
// the span logic read it.
//
// This lives in the Marketplace panel, whose width the user drags — a media query
// would answer about the viewport, which is the wrong element entirely.

import { MAX_TILE_SPAN } from '~/utils/community/tileSpan'

export interface GridColumnsOptions {
  /** Narrowest a single card may be before a column is dropped. */
  minCardPx?: number
  /** Track gap, so the arithmetic matches what the grid actually renders. */
  gapPx?: number
  /**
   * Hard cap on the column count. Defaults to MAX_TILE_SPAN, because a span grid
   * cannot have fewer tracks than the widest tile spans. Grids whose tiles never
   * span (the Links pickers) pass their own, larger cap — clamping those to 3 is
   * what made a 72px-minimum tile render 480px wide.
   */
  max?: number
}

export function useGridColumns(
  el: Ref<HTMLElement | null>,
  options: GridColumnsOptions = {}
) {
  const minCard = options.minCardPx ?? 150
  const gap = options.gapPx ?? 6
  const max = Math.max(1, Math.round(options.max ?? MAX_TILE_SPAN))

  const width = ref(0)
  const columns = computed(() => {
    if (width.value <= 0) return 1
    // n columns need n * minCard + (n - 1) * gap; solved for n and floored.
    const fit = Math.floor((width.value + gap) / (minCard + gap))
    return Math.min(Math.max(fit, 1), max)
  })

  let observer: ResizeObserver | null = null

  function measure(target: HTMLElement) {
    width.value = target.clientWidth
  }

  onMounted(() => {
    if (typeof ResizeObserver === 'undefined') {
      // No observer (happy-dom, ancient browsers): one measurement is still better
      // than assuming a single column forever.
      if (el.value) measure(el.value)
      return
    }
    observer = new ResizeObserver((entries) => {
      const entry = entries[0]
      if (entry) width.value = entry.contentRect.width
    })
    // NO synchronous `clientWidth` read here. The grid element is swapped in just after
    // its cards are (skeleton grid -> real grid, 24 cards at once), and a layout read at
    // that moment forces the browser to style + lay out the whole freshly built subtree
    // — and the document under it — right then, mid-mount: measured at 233 ms on the
    // Marketplace's first open. Observing the element is enough: the observer reports its
    // size in the same frame's rendering step, after the browser has laid out once for its
    // own reasons and before paint. The previous width is kept in between, so a grid
    // swapped for another of the same container never drops back to one column.
    watch(
      el,
      (next, previous) => {
        if (previous) observer?.unobserve(previous)
        if (next) observer?.observe(next)
      },
      { immediate: true }
    )
  })

  onBeforeUnmount(() => {
    observer?.disconnect()
    observer = null
  })

  return { columns, width }
}
