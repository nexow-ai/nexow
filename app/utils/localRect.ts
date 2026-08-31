// getBoundingClientRect is in viewport (visual) pixels. CSS `zoom` on <html>
// (see useUiZoom) inflates those without changing offsetWidth / SVG user units.
// Dividing by the visual-to-layout scale puts a live rect back into the host's
// coordinate space — which is what an overlay SVG with no viewBox actually draws
// in. Transforms on the *measured* element stay: they move the rect relative to
// the host, and we only undo the host's own scale (the zoom).

export interface LocalBox {
  left: number
  right: number
  top: number
  bottom: number
}

export interface LocalFrame {
  width: number
  height: number
  rel: (rect: DOMRectReadOnly) => LocalBox
  /** A length in the host's local space (radius probes, stroke insets). */
  len: (visual: number) => number
}

type LayoutHost = Pick<HTMLElement, 'offsetWidth' | 'offsetHeight' | 'getBoundingClientRect'>

/**
 * A coordinate frame whose origin is `host`'s top-left and whose units are its
 * layout (CSS) pixels, even when CSS zoom has stretched getBoundingClientRect.
 */
export function localFrame(host: LayoutHost): LocalFrame {
  const box = host.getBoundingClientRect()
  const sx = host.offsetWidth && box.width ? box.width / host.offsetWidth : 1
  const sy = host.offsetHeight && box.height ? box.height / host.offsetHeight : 1
  return {
    width: box.width / sx,
    height: box.height / sy,
    rel: (rect) => ({
      left: (rect.left - box.left) / sx,
      right: (rect.right - box.left) / sx,
      top: (rect.top - box.top) / sy,
      bottom: (rect.bottom - box.top) / sy
    }),
    len: (visual) => visual / sx
  }
}
