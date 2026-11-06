// Draws a widget's installed-app icons in the browser.
//
// Each OS wants a different shape of the same picture, and Chromium wants real PNGs at real
// sizes, while the stored icon is one 512px square that can be a JPEG. This happens here
// because the Worker has no image library, and the browser also has what the Worker never
// would: the colour-emoji font.
//
// The pure parts (colour choices, sizing) are exported separately so node tests cover them.

import { widgetIconGlyphSvg } from './glyphs'
import { WIDGET_PWA_DEFAULT_ACCENT, type WidgetPwaIcons } from './identity'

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

/** How much of the square a symbol fills. The stored icon matches the mobile editor. */
const SCALE_EMOJI = 0.56
const SCALE_GLYPH = 0.5
/** A maskable icon's safe zone is the centred circle of 80% diameter. A square fits inside
 *  it up to about 0.56 of the edge, and an emoji's bounding box is not exact. */
const SCALE_MASKABLE = 0.46
/** Roughly a desktop launcher's own corner radius. */
const CORNER = 0.225
const SPLASH_EDGE = 224

function channel(hex: string, at: number): number {
  return parseInt(hex.slice(at, at + 2), 16)
}

/** WCAG relative luminance, 0 to 1. */
export function relativeLuminance(hex: string): number {
  const linear = (value: number) => {
    const c = value / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * linear(channel(hex, 1)) + 0.7152 * linear(channel(hex, 3)) + 0.0722 * linear(channel(hex, 5))
}

/** The colour to draw on this background. Same threshold as the mobile editor. */
export function iconInk(background: string): string {
  return relativeLuminance(background) > 0.6 ? '#111827' : '#FFFFFF'
}

/**
 * The colour a picture reads as, for the launch splash and title bar.
 *
 * A plain average of a photo is mud, so each pixel counts in proportion to how saturated it
 * is, which lets the subject's colour win over a grey background. A picture with no colour
 * in it falls back to its plain average, because everything weighs about the same.
 */
export function accentFromPixels(data: Uint8ClampedArray | number[]): string {
  let red = 0
  let green = 0
  let blue = 0
  let total = 0
  for (let i = 0; i + 3 < data.length; i += 4) {
    const r = data[i]!
    const g = data[i + 1]!
    const b = data[i + 2]!
    if (data[i + 3]! < 128) continue
    const max = Math.max(r, g, b)
    const min = Math.min(r, g, b)
    const saturation = max === 0 ? 0 : (max - min) / max
    const weight = 0.02 + saturation * saturation
    red += r * weight
    green += g * weight
    blue += b * weight
    total += weight
  }
  if (!total) return WIDGET_PWA_DEFAULT_ACCENT
  const hex = (value: number) => Math.round(value / total).toString(16).padStart(2, '0')
  return `#${hex(red)}${hex(green)}${hex(blue)}`.toUpperCase()
}

/** The largest centred square of an image, as a crop. */
export function centeredCrop(width: number, height: number): IconCrop {
  const edge = Math.min(width, height)
  return {
    x: (width - edge) / 2 / width,
    y: (height - edge) / 2 / height,
    width: edge / width,
    height: edge / height
  }
}

/** What an icon starts as when the widget has none: a symbol on a colour, the same one for
 *  the same widget every time. */
export function defaultWidgetIconChoice(seed: string, names: readonly string[]): WidgetIconChoice {
  let hash = 0
  for (let i = 0; i < seed.length; i++) hash = (hash * 31 + seed.charCodeAt(i)) >>> 0
  const colourful = WIDGET_ICON_BACKGROUNDS.slice(0, 10)
  return {
    kind: 'glyph',
    glyph: names[hash % names.length] ?? 'sparkles',
    background: colourful[(hash >>> 8) % colourful.length]!
  }
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    // Without this a remote picture taints the canvas and toBlob throws. Our storage bucket
    // answers with CORS. A local data: or blob: URL has no origin to ask.
    if (/^https?:/.test(url)) image.crossOrigin = 'anonymous'
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('Could not load that picture'))
    image.src = url
  })
}

function makeCanvas(edge: number): { canvas: HTMLCanvasElement; context: CanvasRenderingContext2D } {
  const canvas = document.createElement('canvas')
  canvas.width = edge
  canvas.height = edge
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Could not draw the icon')
  context.imageSmoothingQuality = 'high'
  return { canvas, context }
}

function toPng(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Could not draw the icon'))), 'image/png')
  })
}

/** Paint the picture onto a square. `scale` overrides how much of it a symbol fills. */
type Painter = (context: CanvasRenderingContext2D, edge: number, scale?: number) => void

async function painterFor(choice: WidgetIconChoice): Promise<{ paint: Painter; accent: string }> {
  if (choice.kind === 'emoji') {
    return {
      accent: choice.background,
      paint(context, edge, scale = SCALE_EMOJI) {
        context.fillStyle = choice.background
        context.fillRect(0, 0, edge, edge)
        const size = edge * scale
        context.font = `${size}px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif`
        context.textAlign = 'center'
        context.textBaseline = 'middle'
        // Emoji sit a little high on the text middle line in every font checked.
        context.fillText(choice.emoji, edge / 2, edge / 2 + size * 0.04)
      }
    }
  }
  if (choice.kind === 'glyph') {
    const svg = widgetIconGlyphSvg(choice.glyph, iconInk(choice.background))
    if (!svg) throw new Error('Unknown symbol')
    const image = await loadImage(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`)
    return {
      accent: choice.background,
      paint(context, edge, scale = SCALE_GLYPH) {
        context.fillStyle = choice.background
        context.fillRect(0, 0, edge, edge)
        const size = edge * scale
        context.drawImage(image, (edge - size) / 2, (edge - size) / 2, size, size)
      }
    }
  }
  const image = await loadImage(choice.url)
  const crop = choice.crop ?? centeredCrop(image.naturalWidth, image.naturalHeight)
  const source = {
    x: crop.x * image.naturalWidth,
    y: crop.y * image.naturalHeight,
    width: crop.width * image.naturalWidth,
    height: crop.height * image.naturalHeight
  }
  const sample = makeCanvas(32)
  sample.context.drawImage(image, source.x, source.y, source.width, source.height, 0, 0, 32, 32)
  const accent = accentFromPixels(sample.context.getImageData(0, 0, 32, 32).data)
  return {
    accent,
    // A picture fills the square whatever the scale: the OS crops into it anyway, and
    // shrinking a photo to the safe zone would leave it floating on a coloured plate.
    paint(context, edge) {
      // Under the picture, because iOS paints transparency black.
      context.fillStyle = accent
      context.fillRect(0, 0, edge, edge)
      context.drawImage(image, source.x, source.y, source.width, source.height, 0, 0, edge, edge)
    }
  }
}

function rounded(paint: Painter, edge: number): HTMLCanvasElement {
  const { canvas, context } = makeCanvas(edge)
  context.beginPath()
  context.roundRect(0, 0, edge, edge, edge * CORNER)
  context.clip()
  paint(context, edge)
  return canvas
}

function square(paint: Painter, edge: number, scale?: number): HTMLCanvasElement {
  const { canvas, context } = makeCanvas(edge)
  paint(context, edge, scale)
  return canvas
}

/** Just enough to preview a choice as it's being made: one small picture and its colour. */
export async function previewWidgetIcon(choice: WidgetIconChoice): Promise<{ icon: string; accent: string }> {
  const { paint, accent } = await painterFor(choice)
  return { icon: rounded(paint, SPLASH_EDGE).toDataURL('image/png'), accent }
}

export interface RenderedWidgetIcons {
  /** The stored icon: one whole square, which every reader rounds for itself. */
  square512: Blob
  any192: Blob
  any512: Blob
  maskable512: Blob
  apple180: Blob
  /** Small enough for localStorage: what the first frame of a launch paints. */
  splash: string
  accent: string
}

export async function renderWidgetIcons(choice: WidgetIconChoice): Promise<RenderedWidgetIcons> {
  const { paint, accent } = await painterFor(choice)
  const [square512, any192, any512, maskable512, apple180] = await Promise.all([
    toPng(square(paint, 512)),
    toPng(rounded(paint, 192)),
    toPng(rounded(paint, 512)),
    toPng(square(paint, 512, SCALE_MASKABLE)),
    toPng(square(paint, 180))
  ])
  return { square512, any192, any512, maskable512, apple180, splash: rounded(paint, SPLASH_EDGE).toDataURL('image/png'), accent }
}

/** The slice of the Supabase storage client this needs, so tests can stand in for it. */
export interface IconStorage {
  from(bucket: string): {
    upload(path: string, file: Blob, options: { contentType: string; cacheControl: string; upsert: boolean }): Promise<{ error: unknown }>
    getPublicUrl(path: string): { data: { publicUrl: string } }
  }
}

/**
 * Upload the set under the owner's folder in the bucket the mobile app uses for icons (public
 * reads, owner-foldered writes: 0012). The name carries the time, so a new icon is a new URL
 * and no cache anywhere can keep showing the old one. Earlier files stay, because an installed
 * app may still point at them.
 */
export async function uploadWidgetIcons(
  storage: IconStorage,
  userId: string,
  widgetId: string,
  rendered: RenderedWidgetIcons,
  now = Date.now()
): Promise<{ icons: WidgetPwaIcons; square512: string }> {
  const bucket = storage.from('profile-posts')
  const put = async (name: string, blob: Blob): Promise<string> => {
    const path = `${userId}/widget-icons/${widgetId}-${now}-${name}.png`
    const { error } = await bucket.upload(path, blob, { contentType: 'image/png', cacheControl: '31536000', upsert: false })
    if (error) throw new Error('Could not upload the icon')
    return bucket.getPublicUrl(path).data.publicUrl
  }
  const [square512, any192, any512, maskable512, apple180] = await Promise.all([
    put('square-512', rendered.square512),
    put('any-192', rendered.any192),
    put('any-512', rendered.any512),
    put('maskable-512', rendered.maskable512),
    put('apple-180', rendered.apple180)
  ])
  return { square512, icons: { any192, any512, maskable512, apple180 } }
}
