// Whiteboard board elements: freeform annotations (text, sticky notes, shapes,
// lines, arrows, uploaded images/videos) that live in their own layer on a
// screen — NOT widgets. They render natively (no sandbox iframe), may overlap
// each other and the widgets freely (no drag collision), and each one paints
// either UNDER the widget boxes or ABOVE them (`above`). Stored on the
// Dashboard as an optional `boardElements` array so older persisted payloads
// load unchanged, and ride the same whole-tree persistence / undo / sync as
// the rest of the layout.

export const BOARD_ELEMENT_KINDS = ['text', 'note', 'rect', 'ellipse', 'line', 'arrow', 'image', 'video'] as const
export type BoardElementKind = (typeof BOARD_ELEMENT_KINDS)[number]

/** Orientation of a line/arrow inside its box. */
export type BoardElementDir = 'h' | 'v' | 'dd' | 'du'
export const BOARD_ELEMENT_DIRS: BoardElementDir[] = ['h', 'dd', 'du', 'v']

export interface BoardNoteMedia {
  kind: 'image' | 'video'
  src: string
}

/** A note's media, or undefined when it isn't a usable https image or video. */
export function parseNoteMedia(value: unknown): BoardNoteMedia | undefined {
  if (!value || typeof value !== 'object') return undefined
  const v = value as Record<string, unknown>
  if (v.kind !== 'image' && v.kind !== 'video') return undefined
  if (typeof v.src !== 'string' || !/^https:\/\//i.test(v.src) || v.src.length > 2048) return undefined
  return { kind: v.kind, src: v.src }
}

export interface BoardElement {
  id: string
  kind: BoardElementKind
  // Geometry as fractions of the canvas viewport (0..1), same convention as
  // widgets, so elements scale with the screen and stay glued to the layout.
  fx: number
  fy: number
  fw: number
  fh: number
  /** Paint above the widget boxes instead of under them. */
  above?: boolean
  /** Text content: the text itself, a note's body, a shape's centred label. */
  content?: string
  /** Public media URL for image/video elements (Supabase profile-posts). */
  src?: string
  /** Ink (stroke/text) color; for notes, the paper color. Empty = theme ink. */
  color?: string
  fontSize?: number
  thickness?: number
  /** Shapes: translucent interior fill on/off. */
  filled?: boolean
  /** Lines/arrows: orientation inside the box. */
  dir?: BoardElementDir
  /** Lines/arrows: swap start and end (the arrowhead lands on the other end), so an
   *  arrow can point left / up / up-left without needing four more `dir` values. */
  reverse?: boolean
  /** Sticky notes: a picture or clip shown on the paper above the text. Public https
   *  URL (same bucket as image/video elements), never raw bytes. */
  media?: BoardNoteMedia
  /** Read-only: blocks drag/resize/edit of just this element. */
  locked?: boolean
}

/** Default pixel footprint per kind (drop-centred, clamped to the canvas). */
export const BOARD_ELEMENT_SIZES: Record<BoardElementKind, { w: number; h: number }> = {
  text: { w: 260, h: 120 },
  note: { w: 220, h: 220 },
  rect: { w: 260, h: 180 },
  ellipse: { w: 240, h: 180 },
  line: { w: 280, h: 100 },
  arrow: { w: 280, h: 100 },
  image: { w: 320, h: 240 },
  video: { w: 360, h: 240 }
}

/** Ink swatches ('' = follow the theme's text color). */
export const BOARD_PALETTE = ['', '#ef4444', '#f97316', '#eab308', '#22c55e', '#3b82f6', '#a855f7'] as const

/** Sticky-note paper colors (notes keep dark text on pastel paper). */
export const BOARD_NOTE_COLORS = ['#fef08a', '#fed7aa', '#fbcfe8', '#bbf7d0', '#bfdbfe', '#e9d5ff'] as const

export const BOARD_FONT_SIZES = { min: 10, max: 48, step: 2 } as const
export const BOARD_THICKNESS = { min: 1, max: 12, step: 1 } as const

/** Insert order + icon per kind. Shared by every surface that offers the whole
 *  set at once — the canvas context menu, the empty screen, and the toolbar's
 *  quick-insert flash — so the three can never drift apart. */
export const BOARD_INSERT_MENU: { kind: BoardElementKind; icon: string }[] = [
  { kind: 'image', icon: 'i-lucide-image' },
  { kind: 'video', icon: 'i-lucide-video' },
  { kind: 'text', icon: 'i-lucide-type' },
  { kind: 'note', icon: 'i-lucide-sticky-note' },
  { kind: 'rect', icon: 'i-lucide-square' },
  { kind: 'ellipse', icon: 'i-lucide-circle' },
  { kind: 'line', icon: 'i-lucide-minus' },
  { kind: 'arrow', icon: 'i-lucide-move-up-right' }
]

/** Fresh element of `kind` with per-kind defaults (geometry filled by caller). */
export function boardElementDefaults(kind: BoardElementKind): Pick<BoardElement, 'kind' | 'content' | 'src' | 'color' | 'fontSize' | 'thickness' | 'filled' | 'dir'> {
  return {
    kind,
    content: '',
    src: '',
    color: kind === 'note' ? BOARD_NOTE_COLORS[0] : '',
    fontSize: 16,
    thickness: 2,
    filled: true,
    dir: 'h'
  }
}

export function isBoardMediaKind(kind: BoardElementKind): kind is 'image' | 'video' {
  return kind === 'image' || kind === 'video'
}

/**
 * Does this element carry content of its own — a media source, or text?
 *
 * The phone stack is what this answers for. Reflow throws positions away, and an
 * annotation whose whole meaning IS its position (a frame drawn around a cluster
 * of widgets, a connector arrow between two of them) says nothing as a row in a
 * column, so it sits the small-screen layout out. A photo, a video, a note or a
 * labelled shape still says exactly what it said — it is content the user put on
 * the screen, and it has to survive the trip to a phone rather than quietly
 * disappearing there.
 */
export function boardElementHasContent(el: Pick<BoardElement, 'kind' | 'src' | 'content'>): boolean {
  if (isBoardMediaKind(el.kind)) return !!(el.src ?? '').trim()
  return !!(el.content ?? '').trim()
}
