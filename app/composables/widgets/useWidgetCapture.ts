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
    const shot = await captureWidget(widget.id, { backgroundColor: pageBackground(), pixelRatio: opts?.pixelRatio })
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
   * Composite every live widget on a dashboard canvas into one bounded JPEG-sized
   * raster. Uses the same per-widget sandbox capture as Download image, placed
   * by each iframe's on-screen rect — no getDisplayMedia (which OOMs Chrome on
   * Linux when picking Entire Screen at high resolution).
   */
  async function renderDashboardShot(container: HTMLElement, maxEdge = 1280): Promise<HTMLCanvasElement> {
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

    ctx.fillStyle = pageBackground()
    ctx.fillRect(0, 0, outW, outH)
    const tint = getComputedStyle(container).backgroundColor
    if (!isTransparent(tint)) {
      ctx.fillStyle = tint
      ctx.fillRect(0, 0, outW, outH)
    }

    const pixelRatio = Math.max(0.35, Math.min(1, scale * (window.devicePixelRatio || 1)))

    const jobs: { entry: CaptureEntry; r: DOMRect }[] = []
    for (const entry of registry.values()) {
      const iframe = entry.iframe()
      if (!iframe) continue
      const r = iframe.getBoundingClientRect()
      if (r.width < 1 || r.height < 1) continue
      if (r.bottom < rect0.top || r.top > rect0.bottom || r.right < rect0.left || r.left > rect0.right) continue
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
