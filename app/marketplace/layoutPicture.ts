// A PICTURE OF A SCREEN (or of a workspace's screens), for the publish dialog.
//
// A widget's publish dialog shows what the version looks like (~/marketplace/versionPicture).
// A screen has no capture of its own: it is a layout of widgets, each with its own stored
// preview. So the picture is drawn from those, every widget's preview in its box, the way the
// screen is laid out, on the same 16:10 frame the listing's wireframe uses. A workspace shows
// its first four screens. A box whose widget has no preview on this device (a screen
// installed from someone else, a widget never rendered here) keeps its title on a plain tile.
//
// Only shown, never shipped: a screen listing carries geometry and code, not pictures (its
// card draws the wireframe), so nothing here reaches the publish boundary.

import { markRaw, ref } from 'vue'
import type { ScreenPayload } from '~/marketplace/assetTypes'
import { MAX_PICTURE_CHARS, type VersionPicture } from '~/marketplace/versionPicture'
import { getThumbnail } from '~/widgets/db'

export const PICTURE_W = 640
export const PICTURE_H = 400

const PAD = 12
const GAP = 10
/** Breathing room between neighbouring boxes, so touching widgets read as two. */
const INSET = 1.5
const MAX_SCREENS = 4
const IMAGE_TIMEOUT_MS = 3000

export interface Rect { x: number; y: number; w: number; h: number }

/** One box of a screen, in picture pixels. `ref` is whose preview fills it. */
export interface PictureTile {
  rect: Rect
  ref: string | null
  title: string
  group: boolean
}

/**
 * Where each screen goes: one fills the frame, two sit side by side at their own 16:10, three
 * or four share a 2×2 grid. More than four are not drawn (the card says how many there are).
 */
export function screenCells(count: number): Rect[] {
  const n = Math.min(Math.max(count, 0), MAX_SCREENS)
  if (n === 0) return []
  if (n === 1) return [{ x: PAD, y: PAD, w: PICTURE_W - 2 * PAD, h: PICTURE_H - 2 * PAD }]
  const w = (PICTURE_W - 2 * PAD - GAP) / 2
  if (n === 2) {
    const h = (w * 10) / 16
    const y = (PICTURE_H - h) / 2
    return [{ x: PAD, y, w, h }, { x: PAD + w + GAP, y, w, h }]
  }
  const h = (PICTURE_H - 2 * PAD - GAP) / 2
  return Array.from({ length: n }, (_, i) => ({
    x: PAD + (i % 2) * (w + GAP),
    y: PAD + Math.floor(i / 2) * (h + GAP),
    w,
    h
  }))
}

/** The smallest box drawn, as a fraction of the screen, so every widget stays visible. */
const MIN_FRACTION = 0.02

/** Pull a box's edges in by INSET, less for a box too thin to give that up. */
function inset(start: number, size: number): [number, number] {
  const by = Math.min(INSET, Math.max((size - 1) / 2, 0))
  return [start + by, Math.max(size - 2 * by, 1)]
}

/**
 * A screen's boxes inside its cell: free widgets and groups, clamped to the frame (a
 * scrolling screen can reach past 1; a box down there is drawn as a sliver on the edge rather
 * than off the picture). A group is drawn as one box, filled with the member it shows.
 */
export function screenTiles(screen: ScreenPayload, cell: Rect): PictureTile[] {
  const place = (fx: number, fy: number, fw: number, fh: number): Rect => {
    const left = Math.min(Math.max(fx, 0), 1 - MIN_FRACTION)
    const top = Math.min(Math.max(fy, 0), 1 - MIN_FRACTION)
    const width = Math.min(Math.max(fw, MIN_FRACTION), 1 - left)
    const height = Math.min(Math.max(fh, MIN_FRACTION), 1 - top)
    const [x, w] = inset(cell.x + left * cell.w, width * cell.w)
    const [y, h] = inset(cell.y + top * cell.h, height * cell.h)
    return { x, y, w, h }
  }
  return [
    ...screen.widgets
      .filter((w) => !w.groupRef)
      .map((w) => ({ rect: place(w.fx, w.fy, w.fw, w.fh), ref: w.ref, title: w.title, group: false })),
    ...screen.groups.map((g) => ({
      rect: place(g.fx, g.fy, g.fw, g.fh),
      ref: g.activeMemberRef ?? g.memberRefs[0] ?? null,
      title: g.title,
      group: true
    }))
  ]
}

/** A widget's stored preview (the screen payload's refs are the canvas widget ids). */
async function storedPreview(ref: string): Promise<string | null> {
  return (await getThumbnail(ref).catch(() => undefined))?.dataUrl ?? null
}

function loadImage(src: string | null | undefined): Promise<HTMLImageElement | null> {
  if (!src) return Promise.resolve(null)
  return new Promise((resolve) => {
    const img = new Image()
    const timer = setTimeout(() => resolve(null), IMAGE_TIMEOUT_MS)
    img.onload = () => { clearTimeout(timer); resolve(img) }
    img.onerror = () => { clearTimeout(timer); resolve(null) }
    img.src = src
  })
}

/** The app's own colours, so the picture sits in the dialog like the wireframe does. */
function themeColors() {
  const root = getComputedStyle(document.documentElement)
  const read = (name: string, fallback: string) => root.getPropertyValue(name).trim() || fallback
  return {
    frame: read('--ui-bg-elevated', '#1c1c1f'),
    tile: read('--ui-bg', '#0f0f11'),
    border: read('--ui-border-accented', '#3f3f46'),
    group: read('--ui-primary', '#22c55e'),
    text: read('--ui-text-dimmed', '#71717a')
  }
}

function boxPath(ctx: CanvasRenderingContext2D, r: Rect, radius: number) {
  ctx.beginPath()
  if (typeof ctx.roundRect === 'function') ctx.roundRect(r.x, r.y, r.w, r.h, radius)
  else ctx.rect(r.x, r.y, r.w, r.h)
}

/** Fill the box, cropping the preview to it: centred across, its top kept (a widget's
 *  header and first rows say more about it than its middle). */
function drawCover(ctx: CanvasRenderingContext2D, img: HTMLImageElement, r: Rect) {
  const scale = Math.max(r.w / img.naturalWidth, r.h / img.naturalHeight)
  const sw = r.w / scale
  const sh = r.h / scale
  ctx.drawImage(img, (img.naturalWidth - sw) / 2, 0, sw, sh, r.x, r.y, r.w, r.h)
}

function encode(canvas: HTMLCanvasElement): string | null {
  for (const quality of [0.85, 0.7, 0.55]) {
    const url = canvas.toDataURL('image/jpeg', quality)
    if (url.startsWith('data:image/') && url.length <= MAX_PICTURE_CHARS) return url
  }
  return null
}

/**
 * Draw `screens` as a data URL, or null when there is nothing to draw (no boxes) or nowhere
 * to draw it (no canvas).
 */
export async function composeLayoutPicture(
  screens: readonly ScreenPayload[],
  pictureOf: (ref: string) => Promise<string | null | undefined> = storedPreview
): Promise<string | null> {
  if (typeof document === 'undefined') return null
  const shown = screens.slice(0, MAX_SCREENS)
  const cells = screenCells(shown.length)
  const laid = shown.map((screen, i) => ({ cell: cells[i]!, tiles: screenTiles(screen, cells[i]!) }))
  if (!laid.some((s) => s.tiles.length)) return null

  const canvas = document.createElement('canvas')
  canvas.width = PICTURE_W
  canvas.height = PICTURE_H
  const ctx = canvas.getContext('2d')
  if (!ctx) return null

  const refs = [...new Set(laid.flatMap((s) => s.tiles.map((t) => t.ref)).filter((r): r is string => !!r))]
  const images = new Map(await Promise.all(
    refs.map(async (r) => [r, await loadImage(await pictureOf(r).catch(() => null))] as const)
  ))

  const colors = themeColors()
  ctx.fillStyle = colors.frame
  ctx.fillRect(0, 0, PICTURE_W, PICTURE_H)
  ctx.font = '500 11px system-ui, -apple-system, "Segoe UI", sans-serif'
  ctx.textBaseline = 'top'

  for (const { cell, tiles } of laid) {
    if (laid.length > 1) {
      ctx.save()
      ctx.strokeStyle = colors.border
      ctx.lineWidth = 1
      boxPath(ctx, cell, 6)
      ctx.stroke()
      ctx.restore()
    }
    for (const tile of tiles) {
      const img = tile.ref ? images.get(tile.ref) ?? null : null
      ctx.save()
      boxPath(ctx, tile.rect, 4)
      ctx.clip()
      ctx.fillStyle = colors.tile
      ctx.fillRect(tile.rect.x, tile.rect.y, tile.rect.w, tile.rect.h)
      if (img) drawCover(ctx, img, tile.rect)
      else if (tile.title && tile.rect.w > 28 && tile.rect.h > 16) {
        ctx.fillStyle = colors.text
        ctx.fillText(tile.title, tile.rect.x + 5, tile.rect.y + 4, tile.rect.w - 10)
      }
      ctx.restore()

      ctx.save()
      ctx.strokeStyle = tile.group ? colors.group : colors.border
      ctx.lineWidth = 1
      if (tile.group) ctx.setLineDash([4, 3])
      boxPath(ctx, { x: tile.rect.x + 0.5, y: tile.rect.y + 0.5, w: tile.rect.w - 1, h: tile.rect.h - 1 }, 4)
      ctx.stroke()
      ctx.restore()
    }
  }
  return encode(canvas)
}

/**
 * The picture of `screens` as a publish door holds it (the same shape as a widget's version
 * picture): pending while it is drawn, then drawn. Nothing to retake: it is drawn from the
 * stored previews, and drawing them again gives the same picture.
 */
export function screensPicture(
  screens: readonly ScreenPayload[],
  pictureOf?: (ref: string) => Promise<string | null | undefined>
): VersionPicture {
  const src = ref<string | null>(null)
  const pending = ref(true)
  const drawn = composeLayoutPicture(screens, pictureOf)
    .catch(() => null)
    .then((value) => {
      src.value = value
      pending.value = false
      return value
    })
  return markRaw({
    src,
    pending,
    version: null,
    canRetake: false,
    retake: () => {},
    settled: () => drawn
  })
}
