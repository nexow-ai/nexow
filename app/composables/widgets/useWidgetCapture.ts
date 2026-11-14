// "Download image" plumbing. A widget renders inside an opaque-origin
// `sandbox="allow-scripts"` iframe, so the host can't read its DOM — only the
// iframe itself can rasterize its content (see sandbox.ts `capture()`). Each live
// WidgetRuntime registers a capture fn here; the host asks for a PNG over the
// bridge and either downloads it directly (single widget / active Join tab) or
// composites several onto a canvas (frozen Group / Mosaic) using the members'
// real on-screen rects, so the download mirrors the layout exactly — zoom included
// (the runtime bakes devicePixelRatio × its own zoom into the capture).

export interface WidgetCaptureResult {
  dataUrl: string
  width: number
  height: number
}

interface CaptureEntry {
  // `pixelRatio` overrides the default (devicePixelRatio × zoom) — thumbnails ask
  // for a small ratio so the iframe never rasterizes a huge canvas (which runs on
  // the shared main thread and can freeze the tab).
  capture: (opts?: { backgroundColor?: string; pixelRatio?: number }) => Promise<WidgetCaptureResult>
  iframe: () => HTMLIFrameElement | null
  /**
   * The opaque colour this widget's own code was told to paint on — `widgetColorsFor`
   * of the active theme. Optional so a host that doesn't know it (a test fake) keeps
   * the old page-background fallback.
   *
   * It exists because `pageBackground()` reads `document.body`, and this app never
   * paints `body` — so it has always resolved to white, and every preview ever stored
   * has a WHITE page baked into it, in every theme. A widget that doesn't paint its own
   * background therefore photographs as a white card on a dark canvas.
   */
  background?: () => string
}

// Module-level registry, shared across every caller (mirrors useWidgetFocus).
const registry = new Map<string, CaptureEntry>()

/** True when a CSS color string is fully transparent (or unset). */
function isTransparent(color: string): boolean {
  if (!color) return true
  const c = color.replace(/\s+/g, '')
  return c === 'transparent' || c === 'rgba(0,0,0,0)' || /,0\)$/.test(c)
}

/** The page's opaque background — a safe, on-theme backdrop for the PNG. */
function pageBackground(): string {
  if (typeof document === 'undefined') return '#ffffff'
  const bg = getComputedStyle(document.body).backgroundColor
  return isTransparent(bg) ? '#ffffff' : bg
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('Failed to decode captured image'))
    img.src = src
  })
}

/** Save a data URL to disk as `<name>.png`. */
function saveUrl(url: string, filename: string) {
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
}

/** Turn a widget/group title into a safe PNG filename. */
function toFilename(title: string | undefined): string {
  const base = (title ?? '').trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '')
  return `${base || 'widget'}.png`
}

function roundRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const radius = Math.min(r, w / 2, h / 2)
  ctx.beginPath()
  ctx.moveTo(x + radius, y)
  ctx.arcTo(x + w, y, x + w, y + h, radius)
  ctx.arcTo(x + w, y + h, x, y + h, radius)
  ctx.arcTo(x, y + h, x, y, radius)
  ctx.arcTo(x, y, x + w, y, radius)
  ctx.closePath()
}

/** Dot grid matching `.canvas-grid` when DOM rasterization is unavailable. */
function paintCanvasGrid(ctx: CanvasRenderingContext2D, w: number, h: number, bg: string) {
  ctx.fillStyle = bg
  ctx.fillRect(0, 0, w, h)
  ctx.fillStyle = 'rgba(128,128,128,0.35)'
  const step = 22
  for (let y = 0; y < h; y += step) {
    for (let x = 0; x < w; x += step) {
      ctx.fillRect(x, y, 1, 1)
    }
  }
}

/** Two client rects share some area. */
function intersects(a: DOMRect, b: DOMRect): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top
}

function rectOnCanvas(el: Element, rect0: DOMRect, scale: number) {
  const r = el.getBoundingClientRect()
  return {
    x: (r.left - rect0.left) * scale,
    y: (r.top - rect0.top) * scale,
    w: r.width * scale,
    h: r.height * scale
  }
}

/** Draw widget/group chrome from live DOM boxes (headers + borders). */
function paintDashboardChrome(
  ctx: CanvasRenderingContext2D,
  container: HTMLElement,
  rect0: DOMRect,
  scale: number
) {
  paintCanvasGrid(ctx, ctx.canvas.width, ctx.canvas.height, pageBackground())

  const shells = [
    ...container.querySelectorAll<HTMLElement>('[data-group-id]'),
    ...container.querySelectorAll<HTMLElement>('[data-widget-id]')
  ]
  for (const shell of shells) {
    const inner = shell.querySelector<HTMLElement>('.border') ?? shell
    const styles = getComputedStyle(inner)
    const { x, y, w, h } = rectOnCanvas(shell, rect0, scale)
    if (w < 2 || h < 2) continue
    const fill = styles.backgroundColor
    ctx.fillStyle = isTransparent(fill) ? 'rgba(128,128,128,0.18)' : fill
    roundRectPath(ctx, x, y, w, h, 10 * scale)
    ctx.fill()
    const border = styles.borderColor
    if (!isTransparent(border)) {
      ctx.strokeStyle = border
      ctx.lineWidth = Math.max(1, scale)
      ctx.stroke()
    }
    const title = shell.querySelector<HTMLElement>('.truncate')?.textContent?.trim()
    if (title) {
      ctx.fillStyle = styles.color || '#eee'
      ctx.font = `${Math.max(10, 11 * scale)}px system-ui, sans-serif`
      ctx.fillText(title, x + 8 * scale, y + 16 * scale, w - 16 * scale)
    }
  }
}

/** Rasterize dashboard HTML (grid, widget frames, headers). Iframes are skipped. */
async function rasterizeDashboardDom(
  container: HTMLElement,
  outW: number,
  outH: number
): Promise<HTMLCanvasElement | null> {
  try {
    const htmlToImageUrl = 'https://esm.sh/html-to-image@1'
    const mod = await import(/* @vite-ignore */ htmlToImageUrl) as {
      toCanvas?: (node: HTMLElement, options?: Record<string, unknown>) => Promise<HTMLCanvasElement>
      default?: { toCanvas?: (node: HTMLElement, options?: Record<string, unknown>) => Promise<HTMLCanvasElement> }
    }
    const toCanvas = mod.toCanvas || mod.default?.toCanvas
    if (typeof toCanvas !== 'function') return null

    const pixelRatio = outW / Math.max(1, container.clientWidth)
    const src = await toCanvas(container, {
      pixelRatio,
      skipFonts: true,
      cacheBust: false,
      backgroundColor: pageBackground(),
      // Iframes can't be rasterized (each widget's own capture is painted over its
      // rect below). A boot poster is excluded for a different reason: it is a STILL
      // standing in for a widget that has not painted yet, and a widget that has not
      // painted has no capture to over-paint it with — so it would silently substitute
      // an old picture into an exported screenshot. That is not the exporter's call.
      filter: (node: Node) =>
        !(node instanceof HTMLIFrameElement)
        && !(node instanceof HTMLElement && node.hasAttribute('data-widget-poster')),
      onClone: (doc: Document) => {
        // backdrop-blur renders black in html-to-image — strip it on the clone.
        doc.querySelectorAll<HTMLElement>('*').forEach((el) => {
          el.style.backdropFilter = 'none'
          el.style.setProperty('-webkit-backdrop-filter', 'none')
        })
      }
    })

    if (src.width === outW && src.height === outH) return src
    const out = document.createElement('canvas')
    out.width = outW
    out.height = outH
    out.getContext('2d')!.drawImage(src, 0, 0, outW, outH)
    return out
  } catch {
    return null
  }
}

export function useWidgetCapture() {
  function register(widgetId: string, entry: CaptureEntry) {
    registry.set(widgetId, entry)
  }

  // Only drop the entry if it's still the one being unregistered — a fast
  // remount can register the replacement before the old instance tears down.
  function unregister(widgetId: string, entry?: CaptureEntry) {
    if (!entry || registry.get(widgetId) === entry) registry.delete(widgetId)
  }

  /** Whether this widget currently has a live, capturable runtime. */
  function isCapturable(widgetId: string): boolean {
    return registry.has(widgetId)
  }

  /** The live on-screen size of a widget's iframe, or null if not running. */
  function widgetSize(widgetId: string): { width: number; height: number } | null {
    const el = registry.get(widgetId)?.iframe()
    if (!el) return null
    const r = el.getBoundingClientRect()
    return r.width && r.height ? { width: r.width, height: r.height } : null
  }

  function captureWidget(
    widgetId: string,
    opts?: { backgroundColor?: string; pixelRatio?: number }
  ): Promise<WidgetCaptureResult> {
    const entry = registry.get(widgetId)
    if (!entry) return Promise.reject(new Error(`Widget ${widgetId} is not running`))
    return entry.capture(opts)
  }

  /** Capture one widget and download it (single widget or the active Join tab). */
  async function downloadWidget(widget: { id: string; title?: string }) {
    const { dataUrl } = await captureWidget(widget.id, { backgroundColor: pageBackground() })
    if (!dataUrl) throw new Error('Empty capture')
    saveUrl(dataUrl, toFilename(widget.title))
  }

  // Same rasterize as downloadWidget (opaque page background baked in), but returns
  // the PNG instead of saving it — for callers that forward the image elsewhere
  // (e.g. "Send image to Copilot" attaches it to the chat rather than downloading).
  // `pixelRatio` lets low-stakes callers (thumbnails) request a small raster so the
  // iframe never builds a full-DPR canvas.
  async function snapshotWidget(widget: { id: string }, opts?: { pixelRatio?: number }): Promise<WidgetCaptureResult> {
    // The WIDGET's palette, not the page's — see CaptureEntry.background. Narrowed to
    // this path on purpose: downloadWidget bakes the page ground by design, and
    // renderComposite deliberately captures members transparent.
    const shot = await captureWidget(widget.id, {
      backgroundColor: registry.get(widget.id)?.background?.() || pageBackground(),
      pixelRatio: opts?.pixelRatio
    })
    if (!shot.dataUrl) throw new Error('Empty capture')
    return shot
  }

  // Composite several members onto one canvas, placed by their live on-screen
  // rects relative to `container` (the group body). Reading real rects — rather
  // than recomputing from stored fractions — means header height, tile padding
  // and any layout quirk are reproduced for free. Members capture transparent so
  // the container's fill shows through the tile gaps, matching the screen.
  // Returns the canvas so callers can either download it or read a data URL.
  async function renderComposite(opts: {
    container: HTMLElement
    memberIds: string[]
  }): Promise<HTMLCanvasElement> {
    const rect0 = opts.container.getBoundingClientRect()
    const dpr = window.devicePixelRatio || 1
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(rect0.width * dpr))
    canvas.height = Math.max(1, Math.round(rect0.height * dpr))
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Canvas unavailable')

    // Opaque page base, then the container's own (often translucent) surface tint.
    ctx.fillStyle = pageBackground()
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    const tint = getComputedStyle(opts.container).backgroundColor
    if (!isTransparent(tint)) {
      ctx.fillStyle = tint
      ctx.fillRect(0, 0, canvas.width, canvas.height)
    }

    // Snapshot each member's rect up front, then capture all in parallel.
    const shots = await Promise.all(
      opts.memberIds.map(async (id) => {
        const entry = registry.get(id)
        const iframe = entry?.iframe()
        if (!entry || !iframe) return null
        const r = iframe.getBoundingClientRect()
        try {
          const shot = await entry.capture()
          return { shot, r }
        } catch {
          return null
        }
      })
    )

    let drew = false
    for (const s of shots) {
      if (!s || !s.shot.dataUrl) continue
      const img = await loadImage(s.shot.dataUrl)
      ctx.drawImage(
        img,
        (s.r.left - rect0.left) * dpr,
        (s.r.top - rect0.top) * dpr,
        s.r.width * dpr,
        s.r.height * dpr
      )
      drew = true
    }
    if (!drew) throw new Error('No capturable members')
    return canvas
  }

  /** Composite a group's members and download the result as a PNG. */
  async function downloadComposite(opts: {
    container: HTMLElement
    memberIds: string[]
    title?: string
  }): Promise<void> {
    const canvas = await renderComposite(opts)
    const url = await new Promise<string>((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (blob) resolve(URL.createObjectURL(blob))
        else reject(new Error('Failed to encode image'))
      }, 'image/png')
    })
    saveUrl(url, toFilename(opts.title))
    // The anchor has already fired synchronously; free the blob next tick.
    setTimeout(() => URL.revokeObjectURL(url), 10000)
  }

  /** Composite a group's members and return the PNG (for "Send image to Copilot"). */
  async function snapshotComposite(opts: {
    container: HTMLElement
    memberIds: string[]
  }): Promise<WidgetCaptureResult> {
    const canvas = await renderComposite(opts)
    return { dataUrl: canvas.toDataURL('image/png'), width: canvas.width, height: canvas.height }
  }

  /**
   * Composite the active dashboard: DOM chrome (grid, headers, borders) plus each
   * live widget's sandbox PNG at its iframe rect. No getDisplayMedia.
   *
   * `opts` is for background callers (the screen pictures): `visibleOnly` skips widgets
   * scrolled out of the container's viewport (their capture would land off the picture),
   * and `widgetPixelRatio` caps how big each widget rasterizes — a thumbnail-sized shot
   * has no use for a full-DPR raster, and a large one is what freezes the tab.
   */
  async function renderDashboardShot(
    container: HTMLElement,
    maxEdge = 1280,
    opts?: { widgetPixelRatio?: number; visibleOnly?: boolean }
  ): Promise<HTMLCanvasElement> {
    const rect0 = container.getBoundingClientRect()
    const longest = Math.max(rect0.width, rect0.height, 1)
    const scale = Math.min(1, maxEdge / longest)
    const outW = Math.max(1, Math.round(rect0.width * scale))
    const outH = Math.max(1, Math.round(rect0.height * scale))

    const canvas = document.createElement('canvas')
    canvas.width = outW
    canvas.height = outH
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Canvas unavailable')

    const domLayer = await rasterizeDashboardDom(container, outW, outH)
    if (domLayer) {
      ctx.drawImage(domLayer, 0, 0)
    } else {
      paintDashboardChrome(ctx, container, rect0, scale)
    }

    const pixelRatio = opts?.widgetPixelRatio
      ?? Math.max(0.5, Math.min(1.25, scale * (window.devicePixelRatio || 1)))

    const jobs: { entry: CaptureEntry; r: DOMRect }[] = []
    for (const entry of registry.values()) {
      const iframe = entry.iframe()
      if (!iframe || !container.contains(iframe)) continue
      const r = iframe.getBoundingClientRect()
      if (r.width < 1 || r.height < 1) continue
      if (opts?.visibleOnly && !intersects(r, rect0)) continue
      jobs.push({ entry, r })
    }

    // One widget at a time — parallel sandbox captures spike memory on large dashboards.
    for (const job of jobs) {
      try {
        const shot = await job.entry.capture({ backgroundColor: pageBackground(), pixelRatio })
        if (!shot.dataUrl) continue
        const img = await loadImage(shot.dataUrl)
        ctx.drawImage(
          img,
          (job.r.left - rect0.left) * scale,
          (job.r.top - rect0.top) * scale,
          job.r.width * scale,
          job.r.height * scale
        )
      } catch {
        // skip widgets that fail to rasterize
      }
      await new Promise((r) => setTimeout(r, 0))
    }

    return canvas
  }

  return {
    register,
    unregister,
    isCapturable,
    widgetSize,
    captureWidget,
    snapshotWidget,
    snapshotComposite,
    downloadWidget,
    downloadComposite,
    renderDashboardShot
  }
}
