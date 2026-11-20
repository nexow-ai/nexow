// The size of a MAXIMIZED surface the user has shrunk back from the full viewport:
// a side panel expanded into a sheet (usePanelExpand + `.chrome-panel-expanded`) or
// a canvas widget in full screen (useCanvasBox's `fullscreen`). Both are the same
// thing on screen — a `position: fixed; inset: 0` box over the app — so both take
// the same optional size, and stay centred over the backdrop whatever it is.
//
// One entry per surface (`panel:<id>` / `widget:<id>`). A `null` axis means "fill
// the viewport on that axis", which is not the same as remembering today's window
// width: a sheet left full-width must stay full-width when the window grows.
//
// Applying a size is CSS only (`--nexow-sheet-w` / `--nexow-sheet-h`, read by the
// sheet's own rule): the surface is resized where it stands, never re-parented or
// remounted, so nothing it hosts — a widget iframe above all — is reloaded.
//
// Remembered for the SESSION (sessionStorage): maximizing again later lands on the
// size it was left at, a new tab starts from the full viewport.

export interface SheetSize {
  /** Layout px, or null to fill the viewport on that axis. */
  w: number | null
  h: number | null
}

export interface SheetViewport {
  w: number
  h: number
}

/** Smallest sheet a drag can leave: still a usable widget, title bar included. */
export const SHEET_MIN = { w: 360, h: 280 }

const STORAGE_KEY = 'nexow-sheet-sizes'
let _initialized = false

/**
 * Clamp a requested size into `[SHEET_MIN, viewport]`. An axis that reaches the
 * viewport edge becomes `null` (fill); both at the edge is no size at all.
 */
export function clampSheetSize(size: { w: number; h: number }, viewport: SheetViewport): SheetSize | null {
  const axis = (value: number, min: number, max: number): number | null => {
    if (!(max > 0)) return null
    const v = Math.round(Math.max(Math.min(min, max), value))
    return v >= max ? null : v
  }
  const w = axis(size.w, SHEET_MIN.w, viewport.w)
  const h = axis(size.h, SHEET_MIN.h, viewport.h)
  return w == null && h == null ? null : { w, h }
}

function sanitize(input: unknown): Record<string, SheetSize> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {}
  const out: Record<string, SheetSize> = {}
  const axis = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null)
  for (const [key, raw] of Object.entries(input as Record<string, unknown>)) {
    if (!raw || typeof raw !== 'object') continue
    const w = axis((raw as SheetSize).w)
    const h = axis((raw as SheetSize).h)
    if (w != null || h != null) out[key] = { w, h }
  }
  return out
}

/** Vitest-only: let each case start from a clean, re-bound store. */
export function __resetSheetSizeForTests(): void {
  _initialized = false
}

export function useSheetSize() {
  const sizes = useState<Record<string, SheetSize>>(STORAGE_KEY, () => ({}))

  if (import.meta.client && !_initialized) {
    _initialized = true
    try {
      const saved = sessionStorage.getItem(STORAGE_KEY)
      if (saved) sizes.value = sanitize(JSON.parse(saved))
    }
    catch { /* private mode / malformed */ }
    watch(sizes, (v) => {
      try { sessionStorage.setItem(STORAGE_KEY, JSON.stringify(v)) }
      catch { /* private mode */ }
    })
  }

  function sizeFor(key: string): SheetSize | null {
    return sizes.value[key] ?? null
  }

  /** Store `size` for `key`, clamped to the viewport; a full-viewport size clears it. */
  function setSize(key: string, size: { w: number; h: number }, viewport: SheetViewport): void {
    const next = clampSheetSize(size, viewport)
    const prev = sizes.value[key]
    if (!next) {
      if (prev) resetSize(key)
      return
    }
    if (prev && prev.w === next.w && prev.h === next.h) return
    sizes.value = { ...sizes.value, [key]: next }
  }

  /** Back to the full viewport. */
  function resetSize(key: string): void {
    if (!(key in sizes.value)) return
    const next = { ...sizes.value }
    delete next[key]
    sizes.value = next
  }

  /** The custom properties the sheet's CSS reads; undefined while it fills the viewport. */
  function styleFor(key: string): Record<string, string> | undefined {
    const size = sizes.value[key]
    if (!size) return undefined
    const style: Record<string, string> = {}
    if (size.w != null) style['--nexow-sheet-w'] = `${size.w}px`
    if (size.h != null) style['--nexow-sheet-h'] = `${size.h}px`
    return style
  }

  return { sizes, sizeFor, setSize, resetSize, styleFor }
}
