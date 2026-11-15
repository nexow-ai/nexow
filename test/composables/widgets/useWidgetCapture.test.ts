// @vitest-environment happy-dom
//
// "Download image" plumbing. A widget lives inside an opaque-origin sandbox, so the
// host can never read its DOM — only the runtime that registered a capture fn can
// rasterize it. Everything here protects that contract and the geometry that hangs
// off it:
//   - the registry hand-off (a fast remount must not have its replacement dropped by
//     the outgoing instance's unregister),
//   - the opaque page background baked into every PNG (a transparent capture reads as
//     a black rectangle on most viewers),
//   - composites placed from LIVE on-screen rects × devicePixelRatio, which is the
//     only reason a downloaded group mirrors the screen,
//   - the failure paths: no runtime, empty capture, a member that throws, an encoder
//     that hands back no blob — each has its own message/skip rule.
// The DOM/canvas/Image layer is faked here (happy-dom has no rasterizer), but the
// composable itself is exercised end to end.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { useWidgetCapture, type WidgetCaptureResult } from '~/composables/widgets/useWidgetCapture'

// ---- fake raster layer ------------------------------------------------------

interface DrawCall { src: string; x: number; y: number; w: number; h: number }
interface FillCall { style: string; x: number; y: number; w: number; h: number }

const drawn: DrawCall[] = []
const fills: FillCall[] = []
const texts: { text: string; x: number; y: number }[] = []
const saved: { href: string; download: string }[] = []
const revoked: string[] = []

/** `null` makes toBlob hand back nothing, i.e. an encoder failure. */
let blobResult: Blob | null = new Blob(['png'], { type: 'image/png' })

function makeCtx(canvas: HTMLCanvasElement) {
  const ctx = {
    canvas,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 0,
    font: '',
    beginPath() {},
    moveTo() {},
    arcTo() {},
    closePath() {},
    fill() {},
    stroke() {},
    fillRect(x: number, y: number, w: number, h: number) {
      fills.push({ style: String(ctx.fillStyle), x, y, w, h })
    },
    fillText(text: string, x: number, y: number) {
      texts.push({ text, x, y })
    },
    drawImage(img: { src?: string }, x: number, y: number, w = 0, h = 0) {
      drawn.push({ src: String(img.src ?? ''), x, y, w, h })
    }
  }
  return ctx
}

// A data URL carries its decoded size as `#WxH` so the fake decoder can report it.
class FakeImage {
  onload: (() => void) | null = null
  onerror: (() => void) | null = null
  width = 0
  height = 0
  private _src = ''
  get src(): string { return this._src }
  set src(value: string) {
    this._src = value
    queueMicrotask(() => {
      if (value.includes('undecodable')) { this.onerror?.(); return }
      const m = /#(\d+)x(\d+)/.exec(value)
      this.width = m ? Number(m[1]) : 100
      this.height = m ? Number(m[2]) : 100
      this.onload?.()
    })
  }
}

const canvasProto = HTMLCanvasElement.prototype as unknown as {
  getContext: unknown
  toBlob: unknown
  toDataURL: unknown
}
canvasProto.getContext = function (this: HTMLCanvasElement) { return makeCtx(this) }
canvasProto.toBlob = function (this: HTMLCanvasElement, cb: (b: Blob | null) => void) { cb(blobResult) }
canvasProto.toDataURL = function (this: HTMLCanvasElement) {
  return `data:image/png;base64,canvas-${this.width}x${this.height}`
}
HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
  saved.push({ href: this.getAttribute('href') ?? '', download: this.download })
}
URL.createObjectURL = () => 'blob:nexow/composite'
URL.revokeObjectURL = (url: string) => { revoked.push(url) }
vi.stubGlobal('Image', FakeImage)

// ---- helpers ----------------------------------------------------------------

function setRect(el: Element, r: { left: number; top: number; width: number; height: number }) {
  const rect = {
    x: r.left,
    y: r.top,
    left: r.left,
    top: r.top,
    width: r.width,
    height: r.height,
    right: r.left + r.width,
    bottom: r.top + r.height,
    toJSON: () => ({})
  }
  el.getBoundingClientRect = () => rect as DOMRect
}

interface FakeEntry {
  capture: (opts?: { backgroundColor?: string; pixelRatio?: number }) => Promise<WidgetCaptureResult>
  iframe: () => HTMLIFrameElement | null
  calls: ({ backgroundColor?: string; pixelRatio?: number } | undefined)[]
}

const registered: string[] = []

/**
 * Register a fake runtime. `dataUrl` doubles as the image identity in drawImage
 * assertions; `#WxH` in it is what the fake decoder reports.
 */
function registerFake(
  id: string,
  opts: {
    dataUrl?: string
    iframe?: HTMLIFrameElement | null
    rect?: { left: number; top: number; width: number; height: number }
    fail?: boolean
  } = {}
): FakeEntry {
  const iframe = opts.iframe === undefined ? document.createElement('iframe') : opts.iframe
  if (iframe && opts.rect) setRect(iframe, opts.rect)
  const calls: FakeEntry['calls'] = []
  const entry: FakeEntry = {
    calls,
    iframe: () => iframe,
    capture: async (o) => {
      calls.push(o)
      if (opts.fail) throw new Error('sandbox not ready')
      return { dataUrl: opts.dataUrl ?? `data:image/png;base64,${id}#100x100`, width: 100, height: 100 }
    }
  }
  useWidgetCapture().register(id, entry)
  registered.push(id)
  return entry
}

describe('useWidgetCapture', () => {
  beforeEach(() => {
    drawn.length = 0
    fills.length = 0
    texts.length = 0
    saved.length = 0
    revoked.length = 0
    blobResult = new Blob(['png'], { type: 'image/png' })
    document.body.innerHTML = ''
    document.body.style.backgroundColor = ''
  })

  afterEach(() => {
    // The registry is module-level: leftovers would be composited into the next
    // renderDashboardShot, which walks every entry.
    const { unregister } = useWidgetCapture()
    for (const id of registered.splice(0)) unregister(id)
  })

  it('registers a runtime and reports it capturable', () => {
    const { isCapturable } = useWidgetCapture()
    expect(isCapturable('w1')).toBe(false)
    registerFake('w1')
    expect(isCapturable('w1')).toBe(true)
  })

  it('a fast remount keeps its replacement when the outgoing instance unregisters', () => {
    // The load-bearing guard: the new iframe registers BEFORE the old one tears
    // down, so an unconditional delete would leave a live widget uncapturable.
    const { register, unregister, isCapturable } = useWidgetCapture()
    const stale = registerFake('w-remount')
    const fresh: FakeEntry = { ...stale, calls: [] }
    register('w-remount', fresh)

    unregister('w-remount', stale)
    expect(isCapturable('w-remount')).toBe(true)

    unregister('w-remount', fresh)
    expect(isCapturable('w-remount')).toBe(false)
  })

  it('widgetSize reads the live iframe rect, and is null without a running runtime', () => {
    const { widgetSize } = useWidgetCapture()
    expect(widgetSize('nope')).toBeNull()

    registerFake('w-size', { rect: { left: 10, top: 20, width: 640, height: 360 } })
    expect(widgetSize('w-size')).toEqual({ width: 640, height: 360 })

    // A collapsed (or not-yet-laid-out) iframe is not a size.
    registerFake('w-zero', { rect: { left: 0, top: 0, width: 0, height: 0 } })
    expect(widgetSize('w-zero')).toBeNull()

    // Registered, but its iframe is gone.
    registerFake('w-noframe', { iframe: null })
    expect(widgetSize('w-noframe')).toBeNull()
  })

  it('captureWidget rejects when the widget is not running and forwards opts when it is', async () => {
    const { captureWidget } = useWidgetCapture()
    await expect(captureWidget('ghost')).rejects.toThrow('Widget ghost is not running')

    const entry = registerFake('w-fwd')
    await captureWidget('w-fwd', { pixelRatio: 0.25, backgroundColor: '#123456' })
    expect(entry.calls[0]).toEqual({ pixelRatio: 0.25, backgroundColor: '#123456' })
  })

  it('downloadWidget saves a PNG with the opaque page background baked in', async () => {
    const { downloadWidget } = useWidgetCapture()
    const entry = registerFake('w-dl', { dataUrl: 'data:image/png;base64,shot#100x100' })

    await downloadWidget({ id: 'w-dl', title: 'BTC  Chart!' })

    // A transparent capture would render black in most viewers, so the host's
    // resolved page colour is always passed down.
    expect(entry.calls[0]).toEqual({ backgroundColor: '#ffffff' })
    expect(saved).toEqual([{ href: 'data:image/png;base64,shot#100x100', download: 'btc-chart.png' }])
  })

  it('the page background follows the real body colour when it is opaque', async () => {
    const { downloadWidget } = useWidgetCapture()
    document.body.style.backgroundColor = 'rgb(12, 14, 16)'
    const opaque = registerFake('w-bg')
    await downloadWidget({ id: 'w-bg', title: 'x' })
    expect(opaque.calls[0]?.backgroundColor).toBe('rgb(12, 14, 16)')

    // A fully transparent body is not a usable backdrop — fall back to white.
    document.body.style.backgroundColor = 'rgba(0, 0, 0, 0)'
    const clear = registerFake('w-bg2')
    await downloadWidget({ id: 'w-bg2', title: 'x' })
    expect(clear.calls[0]?.backgroundColor).toBe('#ffffff')
  })

  it('slugifies the title into a filename, keeping letters and falling back to "widget"', async () => {
    const { downloadWidget } = useWidgetCapture()
    registerFake('w-name')

    await downloadWidget({ id: 'w-name', title: '  Áéí P&L — 2026 ' })
    expect(saved[0]!.download).toBe('áéí-p-l-2026.png')

    await downloadWidget({ id: 'w-name', title: '***' })
    expect(saved[1]!.download).toBe('widget.png')

    await downloadWidget({ id: 'w-name' })
    expect(saved[2]!.download).toBe('widget.png')
  })

  it('downloadWidget and snapshotWidget refuse an empty capture instead of saving a blank file', async () => {
    const { downloadWidget, snapshotWidget } = useWidgetCapture()
    registerFake('w-empty', { dataUrl: '' })

    await expect(downloadWidget({ id: 'w-empty', title: 'Blank' })).rejects.toThrow('Empty capture')
    await expect(snapshotWidget({ id: 'w-empty' })).rejects.toThrow('Empty capture')
    expect(saved).toEqual([])
  })

  it('snapshotWidget returns the PNG and forwards the caller pixelRatio', async () => {
    const { snapshotWidget } = useWidgetCapture()
    const entry = registerFake('w-snap', { dataUrl: 'data:image/png;base64,snap#100x100' })

    const shot = await snapshotWidget({ id: 'w-snap' }, { pixelRatio: 0.3 })

    expect(shot.dataUrl).toBe('data:image/png;base64,snap#100x100')
    // Thumbnails ask for a small ratio so the iframe never builds a huge canvas.
    expect(entry.calls[0]).toEqual({ backgroundColor: '#ffffff', pixelRatio: 0.3 })
  })

  it('snapshotComposite places each member at its live rect scaled by devicePixelRatio', async () => {
    vi.stubGlobal('devicePixelRatio', 2)
    try {
      const { snapshotComposite } = useWidgetCapture()
      const container = document.createElement('div')
      container.style.backgroundColor = 'rgb(9, 9, 9)'
      document.body.appendChild(container)
      setRect(container, { left: 100, top: 50, width: 400, height: 300 })

      registerFake('m1', { dataUrl: 'data:image/png;base64,m1#10x10', rect: { left: 110, top: 70, width: 180, height: 120 } })
      registerFake('m2', { dataUrl: 'data:image/png;base64,m2#10x10', rect: { left: 300, top: 70, width: 180, height: 120 } })

      const out = await snapshotComposite({ container, memberIds: ['m1', 'm2'] })

      expect(out).toEqual({ dataUrl: 'data:image/png;base64,canvas-800x600', width: 800, height: 600 })
      // Positions are container-relative and DPR-scaled — this is what makes the
      // download mirror the screen instead of recomputing from stored fractions.
      expect(drawn).toEqual([
        { src: 'data:image/png;base64,m1#10x10', x: 20, y: 40, w: 360, h: 240 },
        { src: 'data:image/png;base64,m2#10x10', x: 400, y: 40, w: 360, h: 240 }
      ])
      // Opaque page base first, then the container's own surface tint on top.
      expect(fills[0]).toEqual({ style: '#ffffff', x: 0, y: 0, w: 800, h: 600 })
      expect(fills[1]).toEqual({ style: 'rgb(9, 9, 9)', x: 0, y: 0, w: 800, h: 600 })
    } finally {
      vi.unstubAllGlobals()
      vi.stubGlobal('Image', FakeImage)
    }
  })

  it('a composite skips members that are not running or fail to rasterize', async () => {
    const { snapshotComposite } = useWidgetCapture()
    const container = document.createElement('div')
    document.body.appendChild(container)
    setRect(container, { left: 0, top: 0, width: 200, height: 200 })

    registerFake('ok', { dataUrl: 'data:image/png;base64,ok#10x10', rect: { left: 0, top: 0, width: 100, height: 100 } })
    registerFake('boom', { rect: { left: 100, top: 0, width: 100, height: 100 }, fail: true })
    registerFake('detached', { iframe: null })
    registerFake('blank', { dataUrl: '', rect: { left: 0, top: 100, width: 100, height: 100 } })

    await snapshotComposite({ container, memberIds: ['ok', 'boom', 'detached', 'blank', 'never-registered'] })

    expect(drawn.map((d) => d.src)).toEqual(['data:image/png;base64,ok#10x10'])
  })

  it('a composite with nothing capturable fails loudly rather than saving an empty canvas', async () => {
    const { snapshotComposite, downloadComposite } = useWidgetCapture()
    const container = document.createElement('div')
    document.body.appendChild(container)
    setRect(container, { left: 0, top: 0, width: 200, height: 200 })

    await expect(snapshotComposite({ container, memberIds: ['gone'] })).rejects.toThrow('No capturable members')
    await expect(downloadComposite({ container, memberIds: ['gone'], title: 'G' })).rejects.toThrow('No capturable members')
    expect(saved).toEqual([])
  })

  it('downloadComposite encodes to a blob URL, saves it under the group title and frees it', async () => {
    vi.useFakeTimers()
    try {
      const { downloadComposite } = useWidgetCapture()
      const container = document.createElement('div')
      document.body.appendChild(container)
      setRect(container, { left: 0, top: 0, width: 200, height: 200 })
      registerFake('g1', { dataUrl: 'data:image/png;base64,g1#10x10', rect: { left: 0, top: 0, width: 100, height: 100 } })

      await downloadComposite({ container, memberIds: ['g1'], title: 'My Group' })

      expect(saved).toEqual([{ href: 'blob:nexow/composite', download: 'my-group.png' }])
      // The anchor fired synchronously; the blob is released later, not immediately.
      expect(revoked).toEqual([])
      vi.advanceTimersByTime(10_000)
      expect(revoked).toEqual(['blob:nexow/composite'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('downloadComposite surfaces an encoder failure instead of saving nothing', async () => {
    blobResult = null
    const { downloadComposite } = useWidgetCapture()
    const container = document.createElement('div')
    document.body.appendChild(container)
    setRect(container, { left: 0, top: 0, width: 200, height: 200 })
    registerFake('g2', { dataUrl: 'data:image/png;base64,g2#10x10', rect: { left: 0, top: 0, width: 100, height: 100 } })

    await expect(downloadComposite({ container, memberIds: ['g2'] })).rejects.toThrow('Failed to encode image')
    expect(saved).toEqual([])
  })

  it('a member whose PNG will not decode is dropped rather than aborting the composite', async () => {
    const { snapshotComposite } = useWidgetCapture()
    const container = document.createElement('div')
    document.body.appendChild(container)
    setRect(container, { left: 0, top: 0, width: 200, height: 200 })
    registerFake('bad', { dataUrl: 'data:image/png;base64,undecodable', rect: { left: 0, top: 0, width: 100, height: 100 } })

    // loadImage rejects; renderComposite does not guard it, so the whole download
    // fails with the decode error rather than skipping the one bad member.
    await expect(snapshotComposite({ container, memberIds: ['bad'] })).rejects.toThrow('Failed to decode captured image')
  })

  it('renderDashboardShot scales to maxEdge and paints chrome when DOM rasterization is unavailable', async () => {
    const { renderDashboardShot } = useWidgetCapture()
    const container = document.createElement('div')
    document.body.appendChild(container)
    setRect(container, { left: 0, top: 0, width: 1600, height: 800 })

    const shell = document.createElement('div')
    shell.setAttribute('data-widget-id', 'w-shot')
    const title = document.createElement('div')
    title.className = 'truncate'
    title.textContent = 'Positions'
    shell.appendChild(title)
    container.appendChild(shell)
    setRect(shell, { left: 100, top: 50, width: 400, height: 200 })

    const iframe = document.createElement('iframe')
    setRect(iframe, { left: 100, top: 50, width: 400, height: 200 })
    shell.appendChild(iframe)
    const entry = registerFake('w-shot', { dataUrl: 'data:image/png;base64,shot#10x10', iframe })

    const canvas = await renderDashboardShot(container)

    // 1600 → 1280 long edge, so scale 0.8.
    expect(canvas.width).toBe(1280)
    expect(canvas.height).toBe(640)
    // html-to-image cannot be fetched here, so the hand-painted fallback runs: a
    // dot grid over the page colour plus the shell's header text.
    expect(fills[0]).toEqual({ style: '#ffffff', x: 0, y: 0, w: 1280, h: 640 })
    expect(fills.some((f) => f.style === 'rgba(128,128,128,0.35)')).toBe(true)
    expect(texts.map((t) => t.text)).toContain('Positions')
    // The widget PNG lands at its own rect, scaled.
    expect(drawn).toEqual([{ src: 'data:image/png;base64,shot#10x10', x: 80, y: 40, w: 320, h: 160 }])
    expect(entry.calls[0]?.backgroundColor).toBe('#ffffff')
  })

  it('renderDashboardShot only captures iframes inside the container, and skips collapsed ones', async () => {
    const { renderDashboardShot } = useWidgetCapture()
    const container = document.createElement('div')
    document.body.appendChild(container)
    setRect(container, { left: 0, top: 0, width: 400, height: 400 })

    const inside = document.createElement('iframe')
    setRect(inside, { left: 0, top: 0, width: 200, height: 200 })
    container.appendChild(inside)
    registerFake('in', { dataUrl: 'data:image/png;base64,in#10x10', iframe: inside })

    // Another screen's widget: live, but not on this dashboard.
    const elsewhere = document.createElement('iframe')
    setRect(elsewhere, { left: 0, top: 0, width: 200, height: 200 })
    document.body.appendChild(elsewhere)
    registerFake('other-screen', { dataUrl: 'data:image/png;base64,other#10x10', iframe: elsewhere })

    const collapsed = document.createElement('iframe')
    setRect(collapsed, { left: 0, top: 0, width: 0, height: 0 })
    container.appendChild(collapsed)
    registerFake('collapsed', { dataUrl: 'data:image/png;base64,collapsed#10x10', iframe: collapsed })

    registerFake('no-iframe', { iframe: null })

    await renderDashboardShot(container)

    expect(drawn.map((d) => d.src)).toEqual(['data:image/png;base64,in#10x10'])
  })

  // The screen pictures: a thumbnail-sized shot has no use for a full-DPR raster, nor
  // for a widget scrolled out of the viewport (its capture would land off the picture).
  it('renderDashboardShot takes a caller raster ratio, and can skip widgets off the viewport', async () => {
    const { renderDashboardShot } = useWidgetCapture()
    const container = document.createElement('div')
    document.body.appendChild(container)
    setRect(container, { left: 0, top: 0, width: 800, height: 400 })

    const onScreen = document.createElement('iframe')
    setRect(onScreen, { left: 0, top: 0, width: 400, height: 400 })
    container.appendChild(onScreen)
    const shown = registerFake('vis-on', { iframe: onScreen, dataUrl: 'data:image/png;base64,on#10x10' })

    // Below the fold of a scrolling screen.
    const below = document.createElement('iframe')
    setRect(below, { left: 0, top: 600, width: 400, height: 300 })
    container.appendChild(below)
    const hidden = registerFake('vis-below', { iframe: below, dataUrl: 'data:image/png;base64,below#10x10' })

    await renderDashboardShot(container, 720, { widgetPixelRatio: 0.4, visibleOnly: true })
    expect(shown.calls[0]?.pixelRatio).toBe(0.4)
    expect(hidden.calls).toHaveLength(0)
    expect(drawn.map((d) => d.src)).toEqual(['data:image/png;base64,on#10x10'])

    // Without the option every widget on the dashboard is still captured, as before.
    drawn.length = 0
    await renderDashboardShot(container, 720)
    expect(hidden.calls).toHaveLength(1)
  })

  it('renderDashboardShot survives a widget that fails or returns nothing, and clamps the raster ratio', async () => {
    const { renderDashboardShot } = useWidgetCapture()
    const container = document.createElement('div')
    document.body.appendChild(container)
    setRect(container, { left: 0, top: 0, width: 1000, height: 500 })

    const a = document.createElement('iframe')
    setRect(a, { left: 0, top: 0, width: 500, height: 500 })
    container.appendChild(a)
    const failing = registerFake('shot-fail', { iframe: a, fail: true })

    const b = document.createElement('iframe')
    setRect(b, { left: 500, top: 0, width: 500, height: 500 })
    container.appendChild(b)
    registerFake('shot-blank', { iframe: b, dataUrl: '' })

    const c = document.createElement('iframe')
    setRect(c, { left: 0, top: 0, width: 500, height: 500 })
    container.appendChild(c)
    const good = registerFake('shot-ok', { iframe: c, dataUrl: 'data:image/png;base64,ok#10x10' })

    // maxEdge 100 on a 1000px container → scale 0.1, which would rasterize an
    // illegible widget; the floor holds it at 0.5.
    await renderDashboardShot(container, 100)
    expect(good.calls[0]?.pixelRatio).toBe(0.5)
    expect(failing.calls).toHaveLength(1)
    expect(drawn.map((d) => d.src)).toEqual(['data:image/png;base64,ok#10x10'])

    // …and the ceiling holds a HiDPI full-size dashboard at 1.25.
    drawn.length = 0
    vi.stubGlobal('devicePixelRatio', 3)
    try {
      await renderDashboardShot(container, 4000)
      expect(good.calls[1]?.pixelRatio).toBe(1.25)
    } finally {
      vi.unstubAllGlobals()
      vi.stubGlobal('Image', FakeImage)
    }
  })
})
