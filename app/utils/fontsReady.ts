// `document.fonts.ready` is not a plain promise getter: per the CSS Font Loading spec
// the user agent must update style and layout to decide whether any fonts are still
// pending, so every read of it is a FORCED style pass over whatever is dirty at the
// time. A boot trace showed exactly that — every SegmentedControl's mount (dozens, one
// panel warm-up after another) charged a 30-70ms style recalc to the line that merely
// subscribed to fonts loading. Read it once per page and hand everyone the same promise.
let ready: Promise<void> | null = null

/** Resolves when the document's fonts have loaded; at once where there is no font API. */
export function whenFontsReady(): Promise<void> {
  if (!import.meta.client || typeof document === 'undefined' || !('fonts' in document)) return Promise.resolve()
  if (!ready) ready = document.fonts.ready.then(() => undefined, () => undefined)
  return ready
}

/** Test seam: forget the cached promise. */
export function __resetFontsReady(): void {
  ready = null
}
