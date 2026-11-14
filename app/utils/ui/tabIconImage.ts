// A picture worn as a screen tab / workspace square icon — a connection's logo (a
// `logo:` token, see connections/logoAssets) or an image the user uploaded.
//
// An upload is stored IN the icon string, as a small data URL: the icon is replicated
// with the screen / workspace, travels in screen bundles and listings, and has to paint
// synchronously on the first frame, offline and in privacy mode alike — a storage URL
// would need the network and an account. So the file is cropped to a centred square and
// redrawn at TAB_ICON_IMAGE_PX before it is kept: a few KB, whatever was picked.
//
// Icons also arrive from other people (an installed screen bundle carries its author's
// icon), so a stored value only counts as a picture when it is a base64 PNG / JPEG / WebP
// data URL under the size cap; anything else stays text, exactly like before.

import { resolveConnectionIcon } from '~/connections/logoAssets'

/** Edge of the stored square. A tab shows it at ~15–18 CSS px; 64 keeps it crisp up to
 *  a 3x screen and still lands around 2–5 KB. */
export const TAB_ICON_IMAGE_PX = 64

/** Generous for 64px (a noisy PNG fallback can reach ~15 KB), tight enough that a
 *  hand-edited or imported value can't bloat the replicated layout. */
export const MAX_UPLOADED_ICON_CHARS = 48_000

const UPLOADED_ICON_RE = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/

export function isUploadedTabIcon(value: string | null | undefined): value is string {
  return !!value
    && value.length <= MAX_UPLOADED_ICON_CHARS
    && value.startsWith('data:image/')
    && UPLOADED_ICON_RE.test(value)
}

/** The picture a tab icon paints, or null when it is a letter / emoji (or a logo this
 *  build no longer ships — the caller then falls back to text). */
export function tabIconImage(value: string | null | undefined): string | null {
  return resolveConnectionIcon(value) ?? (isUploadedTabIcon(value) ? value : null)
}

interface Decoded {
  source: CanvasImageSource
  width: number
  height: number
  release: () => void
}

async function decode(file: Blob): Promise<Decoded> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file)
      return { source: bitmap, width: bitmap.width, height: bitmap.height, release: () => bitmap.close() }
    } catch {
      // SVG blobs (and a few odd formats) only decode through an <img>.
    }
  }
  const url = URL.createObjectURL(file)
  const img = new Image()
  img.decoding = 'async'
  img.src = url
  try {
    await img.decode()
  } catch (err) {
    URL.revokeObjectURL(url)
    throw err
  }
  // An SVG with no intrinsic size reports 0×0; give it a square to be drawn into.
  const width = img.naturalWidth || 256
  const height = img.naturalHeight || 256
  return { source: img, width, height, release: () => URL.revokeObjectURL(url) }
}

/** Crop a picked image to its centred square and redraw it as a small data URL fit to
 *  store as a tab icon. Throws when the file is not a decodable image. */
export async function imageFileToTabIcon(file: Blob, px = TAB_ICON_IMAGE_PX): Promise<string> {
  if (!file.type.startsWith('image/')) throw new Error('Not an image')
  const decoded = await decode(file)
  try {
    const side = Math.min(decoded.width, decoded.height)
    if (!side) throw new Error('Empty image')
    const canvas = document.createElement('canvas')
    canvas.width = px
    canvas.height = px
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('No 2D canvas')
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(
      decoded.source,
      (decoded.width - side) / 2,
      (decoded.height - side) / 2,
      side,
      side,
      0,
      0,
      px,
      px
    )
    // WebP keeps transparency and is a fraction of a PNG; a browser that cannot encode
    // it hands back PNG instead, which is still valid (and still under the cap at 64px).
    let url = canvas.toDataURL('image/webp', 0.9)
    if (!url.startsWith('data:image/webp')) url = canvas.toDataURL('image/png')
    if (!isUploadedTabIcon(url)) throw new Error('Image too large')
    return url
  } finally {
    decoded.release()
  }
}
