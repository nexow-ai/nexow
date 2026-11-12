// What a widget icon can be chosen as, without any of the drawing (that is ./iconRender,
// browser-only). Pure, so the server-side naming contract can name the same choices.

export type WidgetIconChoice =
  | { kind: 'emoji'; emoji: string; background: string }
  | { kind: 'glyph'; glyph: string; background: string }
  /** A square-cropped picture: https, or a local data:/blob: URL. */
  | { kind: 'image'; url: string; crop?: IconCrop }

/** The square to keep, as fractions of the image's width and height. */
export interface IconCrop {
  x: number
  y: number
  width: number
  height: number
}

/** The same backgrounds the mobile editor offers (widget_icon_spec.dart). */
export const WIDGET_ICON_BACKGROUNDS: readonly string[] = [
  '#0D9488', '#2563EB', '#4F46E5', '#9333EA', '#DB2777', '#DC2626', '#EA580C',
  '#D97706', '#16A34A', '#0284C7', '#475569', '#111827', '#F8FAFC'
]
