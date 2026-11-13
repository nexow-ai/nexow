// pdf.js for the PDF viewer: loading the library and its worker, opening a document, and
// drawing pages onto canvases a few at a time.
//
// The LEGACY build: the modern one calls Map.prototype.getOrInsertComputed and
// Math.sumPrecise unpolyfilled, which not every browser this app supports has yet (and the
// worker, a separate realm, can't be polyfilled from here). It is loaded with a dynamic
// import so the ~1.8 MB of pdf.js + worker is only fetched by someone who opens a PDF.
import type { PDFDocumentLoadingTask, PDFDocumentProxy, PDFPageProxy, TextContent } from 'pdfjs-dist/types/src/display/api'

type Pdfjs = typeof import('pdfjs-dist/legacy/build/pdf.mjs')

let pdfjs: Promise<Pdfjs> | null = null

export function loadPdfjs(): Promise<Pdfjs> {
  pdfjs ??= import('pdfjs-dist/legacy/build/pdf.mjs').then((lib) => {
    lib.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/legacy/build/pdf.worker.min.mjs', import.meta.url).href
    return lib
  }).catch((err) => {
    pdfjs = null
    throw err
  })
  return pdfjs
}

export type PdfOpenError = 'password' | 'invalid' | 'failed'

/** Map a getDocument rejection onto what the viewer tells the user. */
export function pdfOpenError(err: unknown): PdfOpenError {
  const name = (err as { name?: string } | null)?.name
  if (name === 'PasswordException') return 'password'
  if (name === 'InvalidPDFException') return 'invalid'
  return 'failed'
}

/** Open a PDF from its bytes. Destroy the returned task to free the document and its worker. */
export async function openPdf(data: ArrayBuffer): Promise<{ task: PDFDocumentLoadingTask, doc: PDFDocumentProxy }> {
  const lib = await loadPdfjs()
  // CMaps (CJK text), the standard fonts and the image decoders' wasm are only fetched by a
  // document that needs them; they are static files of this exact pdf.js release, which
  // Vite can't bundle as the directories the worker expects.
  const assets = `https://cdn.jsdelivr.net/npm/pdfjs-dist@${lib.version}/`
  const task = lib.getDocument({
    data: new Uint8Array(data),
    cMapUrl: `${assets}cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${assets}standard_fonts/`,
    wasmUrl: `${assets}wasm/`,
    iccUrl: `${assets}iccs/`
  })
  try {
    return { task, doc: await task.promise }
  } catch (err) {
    // The task owns a worker; a failed open would otherwise leave it running.
    void task.destroy()
    throw err
  }
}

export function isRenderCancel(err: unknown): boolean {
  const name = (err as { name?: string } | null)?.name
  return name === 'RenderingCancelledException' || name === 'AbortException'
}

/** Free a canvas's backing store now rather than whenever it is collected. */
export function releaseCanvas(canvas: HTMLCanvasElement | null | undefined) {
  if (!canvas) return
  canvas.width = 0
  canvas.height = 0
  canvas.remove()
}

/** Device pixels per CSS px for a page, capped so a deep zoom can't allocate a canvas the
 *  browser refuses (or that takes hundreds of MB). */
export function outputScale(cssWidth: number, cssHeight: number, dpr: number, maxPixels = 16_777_216): number {
  const want = Math.max(1, dpr)
  const area = cssWidth * cssHeight * want * want
  return area > maxPixels ? Math.sqrt(maxPixels / (cssWidth * cssHeight)) : want
}

export interface Job<T> {
  promise: Promise<T | null>
  cancel: () => void
}

/** Draw `page` at `scale` (CSS px per point) and `rotation` onto a NEW canvas. Resolves
 *  null when cancelled. */
export function renderPage(page: PDFPageProxy, scale: number, rotation: number, maxPixels?: number): Job<HTMLCanvasElement> {
  const viewport = page.getViewport({ scale, rotation })
  const out = outputScale(viewport.width, viewport.height, window.devicePixelRatio || 1, maxPixels)
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.floor(viewport.width * out))
  canvas.height = Math.max(1, Math.floor(viewport.height * out))
  const task = page.render({ canvas, viewport, transform: out !== 1 ? [out, 0, 0, out, 0, 0] : undefined })
  return {
    promise: task.promise.then(() => canvas, (err) => {
      releaseCanvas(canvas)
      if (isRenderCancel(err)) return null
      throw err
    }),
    cancel: () => task.cancel()
  }
}

/** Run `first`, then the job it leads to; cancelling stops whichever step is running. */
export function chainJob<A, T>(first: () => Promise<A>, then: (a: A) => Job<T>): Job<T> {
  let cancelled = false
  let inner: Job<T> | null = null
  const promise = first().then((a) => {
    if (cancelled) return null
    inner = then(a)
    return inner.promise
  })
  return {
    promise,
    cancel: () => {
      cancelled = true
      inner?.cancel()
    }
  }
}

export interface RenderQueue {
  /** Queue a job; `low` jobs (thumbnails) wait for every normal one. */
  run: <T>(start: () => Job<T>, low?: boolean) => Job<T>
}

/** At most `concurrency` page renders at once: a zoomed-out view of a long document would
 *  otherwise start dozens together and paint none of them soon. */
export function createRenderQueue(concurrency = 2): RenderQueue {
  interface Entry { start: () => Job<unknown>, inner?: Job<unknown>, done: (v: unknown) => void, fail: (e: unknown) => void }
  const high: Entry[] = []
  const low: Entry[] = []
  let active = 0
  const pump = () => {
    while (active < concurrency && (high.length || low.length)) {
      const e = (high.length ? high : low).shift()!
      active++
      try {
        e.inner = e.start()
      } catch (err) {
        active--
        e.fail(err)
        continue
      }
      e.inner.promise.then(e.done, e.fail).finally(() => {
        active--
        pump()
      })
    }
  }
  return {
    run<T>(start: () => Job<T>, isLow = false): Job<T> {
      let entry!: Entry
      const promise = new Promise<T | null>((resolve, reject) => {
        entry = { start, done: resolve as (v: unknown) => void, fail: reject }
      })
      ;(isLow ? low : high).push(entry)
      queueMicrotask(pump)
      return {
        promise,
        cancel: () => {
          if (entry.inner) return entry.inner.cancel()
          for (const list of [high, low]) {
            const i = list.indexOf(entry)
            if (i >= 0) list.splice(i, 1)
          }
          entry.done(null)
        }
      }
    }
  }
}

/** Text content per page, fetched once (search and the text layer share it). */
export function textContentCache(doc: PDFDocumentProxy) {
  const cache = new Map<number, Promise<TextContent>>()
  return (source: number): Promise<TextContent> => {
    let p = cache.get(source)
    if (!p) {
      p = doc.getPage(source + 1).then((page) => page.getTextContent())
      p.catch(() => cache.delete(source))
      cache.set(source, p)
    }
    return p
  }
}
