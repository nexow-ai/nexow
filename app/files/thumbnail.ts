// A File widget's thumbnail, drawn by the HOST from the file itself.
//
// Thumbnails are normally rasterized inside the sandbox, but a File widget's body is the
// host's viewer painted OVER the sandbox (ctx.embed.file), so that capture would be a blank
// page. The file is right here instead: an image is its own picture, a video has a poster
// frame, a PDF has a first page. Word and Excel have no cheap picture — the widget keeps its
// glyph, like a website widget does.
import type { WidgetFile } from '~/widgets/files'
import { ENTRY_PATH } from '~/widgets/files'
import { findAsset, type AssetPointer } from '~/widgets/assets'
import { assetBytes, posterUrl } from '~/widgets/assetStore'
import { readFileWidget } from '~/utils/dashboard/fileWidget'

const EDGE = 480

function toJpeg(source: CanvasImageSource, w: number, h: number): string | null {
  if (!w || !h) return null
  const scale = Math.min(1, EDGE / Math.max(w, h))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(w * scale))
  canvas.height = Math.max(1, Math.round(h * scale))
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height)
  return canvas.toDataURL('image/jpeg', 0.82)
}

async function imageThumb(blob: Blob): Promise<string | null> {
  const bmp = await createImageBitmap(blob)
  try {
    return toJpeg(bmp, bmp.width, bmp.height)
  } finally {
    bmp.close()
  }
}

async function pdfThumb(bytes: ArrayBuffer): Promise<string | null> {
  // The PDF viewer's own loader (legacy build + worker, see ~/files/pdfRender), so the
  // thumbnail and the viewer share one pdf.js and one worker setup.
  const { openPdf } = await import('~/files/pdfRender')
  const { task, doc } = await openPdf(bytes)
  try {
    const page = await doc.getPage(1)
    const base = page.getViewport({ scale: 1 })
    const viewport = page.getViewport({ scale: EDGE / Math.max(base.width, base.height) })
    const canvas = document.createElement('canvas')
    canvas.width = Math.ceil(viewport.width)
    canvas.height = Math.ceil(viewport.height)
    await page.render({ canvas, viewport }).promise
    return canvas.toDataURL('image/jpeg', 0.82)
  } finally {
    void task.destroy()
  }
}

/** A thumbnail for this file, or null when its kind has no cheap picture. */
export async function fileThumbnail(p: AssetPointer): Promise<string | null> {
  if (typeof document === 'undefined') return null
  if (p.kind === 'image') return imageThumb(new Blob([await assetBytes(p)], { type: p.mime }))
  if (p.kind === 'video') {
    const url = await posterUrl(p)
    if (!url) return null
    return imageThumb(await (await fetch(url)).blob())
  }
  if (p.kind === 'pdf') return pdfThumb(await assetBytes(p))
  return null
}

/** The thumbnail of a File widget, from its tree — or null when the tree is not one. */
export async function fileWidgetThumbnail(files: readonly WidgetFile[]): Promise<string | null> {
  const entry = files.find((f) => f.path === ENTRY_PATH)?.code
  const target = readFileWidget(entry)
  const asset = target ? findAsset(files, target.path) : null
  return asset ? fileThumbnail(asset.pointer) : null
}
