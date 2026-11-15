// A PICTURE OF A SCREEN (or of a workspace's screens), for the publish dialog.
//
// A widget's publish dialog shows what the version looks like (~/marketplace/versionPicture).
// A screen has no capture of its own: it is a layout of widgets, each with its own stored
// preview. So the picture is drawn from those, every widget's preview in its box, the way the
// screen is laid out, on the same 16:10 frame the listing's wireframe uses. A workspace shows
// its first four screens. A box whose widget has no preview on this device (a screen
// installed from someone else, a widget never rendered here) keeps its title on a plain tile.
//
// Shown in the publish dialog AND shipped: the picture on screen is what the listing carries
// (`payload.thumbnail`, migration 0213), trimmed to the listing budget by fitListingPicture.
// A real shot of the screen (~/composables/library/useScreenPictures) is preferred; this
// drawing is the fallback for a screen or workspace that was never photographed.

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
  return drawnPicture(() => composeLayoutPicture(screens, pictureOf))
}

/**
 * A live workspace's picture as a publish door holds it: its screens' own pictures as one
 * mosaic, or — when none of them has been photographed — the drawn layout of `fallback`.
 */
export function mosaicPicture(cells: readonly MosaicCell[], fallback: readonly ScreenPayload[]): VersionPicture {
  return drawnPicture(async () => (await composeMosaicPicture(cells)) ?? composeLayoutPicture(fallback))
}

/** A picture that is drawn once: pending while it is drawn, then drawn. Nothing to retake. */
function drawnPicture(draw: () => Promise<string | null>): VersionPicture {
  const src = ref<string | null>(null)
  const pending = ref(true)
  const drawn = draw()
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

// ---- A workspace's screens as one picture ----------------------------------------------

/** One screen in a workspace mosaic: its picture (a data URL), or its name on a plain tile. */
export interface MosaicCell {
  picture: string | null
  title: string
}

/** Fit the picture whole inside the box, over a blurred fill of itself: a screen shot has
 *  its canvas's shape, and cropping it would cut part of the screen off. */
function drawFitted(ctx: CanvasRenderingContext2D, img: HTMLImageElement, r: Rect) {
  ctx.save()
  ctx.filter = 'blur(14px) saturate(1.2)'
  drawCover(ctx, img, r)
  ctx.restore()
  const scale = Math.min(r.w / img.naturalWidth, r.h / img.naturalHeight)
  const w = img.naturalWidth * scale
  const h = img.naturalHeight * scale
  ctx.drawImage(img, r.x + (r.w - w) / 2, r.y, w, h)
}

/**
 * A workspace's screens as one picture: each screen's own picture in its cell (one fills
 * the frame, two side by side, three or four in a 2×2), the same cells the drawn layout
 * picture uses. A screen with no picture keeps its name on a plain tile. Null when there is
 * nothing to draw, or no canvas.
 */
export async function composeMosaicPicture(cells: readonly MosaicCell[]): Promise<string | null> {
  if (typeof document === 'undefined') return null
  const shown = cells.slice(0, MAX_SCREENS)
  if (!shown.length || !shown.some((c) => c.picture)) return null
  const rects = screenCells(shown.length)

  const canvas = document.createElement('canvas')
  canvas.width = PICTURE_W
  canvas.height = PICTURE_H
  const ctx = canvas.getContext('2d')
  if (!ctx) return null

  const images = await Promise.all(shown.map((c) => loadImage(c.picture)))
  const colors = themeColors()
  ctx.fillStyle = colors.frame
  ctx.fillRect(0, 0, PICTURE_W, PICTURE_H)
  ctx.font = '600 13px system-ui, -apple-system, "Segoe UI", sans-serif'
  ctx.textBaseline = 'top'

  shown.forEach((cell, i) => {
    const r = rects[i]!
    const img = images[i]
    ctx.save()
    boxPath(ctx, r, 8)
    ctx.clip()
    ctx.fillStyle = colors.tile
    ctx.fillRect(r.x, r.y, r.w, r.h)
    if (img) drawFitted(ctx, img, r)
    else if (cell.title) {
      ctx.fillStyle = colors.text
      ctx.fillText(cell.title, r.x + 10, r.y + 10, r.w - 20)
    }
    ctx.restore()
    ctx.save()
    ctx.strokeStyle = colors.border
    ctx.lineWidth = 1
    boxPath(ctx, { x: r.x + 0.5, y: r.y + 0.5, w: r.w - 1, h: r.h - 1 }, 8)
    ctx.stroke()
    ctx.restore()
  })
  return encode(canvas)
}

// ---- The picture a listing carries -------------------------------------------------------

/**
 * What a published screen or workspace listing can carry. The backing post's whole artifact
 * must stay within 200,000 characters (profile_posts_artifact_len), and it also holds the
 * box preview — a workspace's can run to tens of KB — so the picture gets a smaller budget.
 */
export const LISTING_PICTURE_MAX_CHARS = 120_000

/**
 * `dataUrl` within `maxChars`: as it is when it already fits, else re-encoded smaller and at
 * lower quality until it does. Null when it can't be made to fit (or isn't an image).
 */
export async function fitListingPicture(
  dataUrl: string | null | undefined,
  maxChars = LISTING_PICTURE_MAX_CHARS
): Promise<string | null> {
  if (!dataUrl || !dataUrl.startsWith('data:image/')) return null
  if (dataUrl.length <= maxChars) return dataUrl
  if (typeof document === 'undefined') return null
  const img = await loadImage(dataUrl)
  if (!img || !img.naturalWidth || !img.naturalHeight) return null
  for (const scale of [1, 0.8, 0.6, 0.45]) {
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale))
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale))
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
    for (const quality of [0.72, 0.58, 0.45]) {
      const url = canvas.toDataURL('image/jpeg', quality)
      if (url.startsWith('data:image/') && url.length <= maxChars) return url
    }
  }
  return null
}
