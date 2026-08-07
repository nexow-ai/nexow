// Protects the "ghost fly" hand-off: after a widget's first version renders, a
// thumbnail arcs from its canvas box into the Library toggle so the user sees where
// their creation was filed.
//
// Everything here is guard rails. The animation is pure delight, so it must NEVER be
// scheduled against an unmeasurable source/target (the flyer would launch from 0,0 or
// land off-screen), never fight reduced-motion, and never fire twice for the same
// widget — the once-per-session set is module-scoped precisely because each WidgetView
// instance would otherwise re-fly on every later version. The caller treats a `false`
// return as "done" too, so the skip paths returning false is the load-bearing part.
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { useWidgetFly } from '~/composables/widgets/useWidgetFly'

/** Elements created per test, torn down afterwards. */
const created: HTMLElement[] = []

/**
 * happy-dom has no layout engine, so getBoundingClientRect() answers all-zeros for
 * every element — which is exactly the "unmeasurable" case the composable refuses.
 * Give the element a real rect so the measurable path can be exercised too.
 */
function place(attrs: Record<string, string>, rect: { x: number; y: number; w: number; h: number } | null) {
  const el = document.createElement('div')
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v)
  document.body.appendChild(el)
  created.push(el)
  const x = rect?.x ?? 0
  const y = rect?.y ?? 0
  const width = rect?.w ?? 0
  const height = rect?.h ?? 0
  const measured = {
    x,
    y,
    width,
    height,
    left: x,
    top: y,
    right: x + width,
    bottom: y + height,
    toJSON: () => ({})
  } as DOMRect
  el.getBoundingClientRect = () => measured
  return el
}

// The composable reads `window.matchMedia` directly, so patch the window object
// itself rather than a global alias that may not be the same reference.
const realMatchMedia = window.matchMedia
function setMatchMedia(value: unknown) {
  Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value })
}
function setReducedMotion(reduce: boolean) {
  setMatchMedia((query: string) => ({
    matches: reduce && query.includes('prefers-reduced-motion'),
    media: query,
    addEventListener() {},
    removeEventListener() {}
  }))
}

describe('useWidgetFly', () => {
  beforeEach(() => {
    setReducedMotion(false)
    useWidgetFly().clearRequest()
  })

  afterEach(() => {
    while (created.length) created.pop()!.remove()
    setMatchMedia(realMatchMedia)
  })

  it('schedules a flight from the box centre to the Library toggle centre', () => {
    place({ 'data-widget-id': 'w-1' }, { x: 100, y: 200, w: 300, h: 100 })
    place({ 'data-panel-toggle': 'library' }, { x: 900, y: 10, w: 40, h: 40 })
    const { request, flyToLibrary } = useWidgetFly()

    expect(flyToLibrary({ widgetId: 'w-1', dataUrl: 'data:image/png;base64,AAA' })).toBe(true)
    expect(request.value).toMatchObject({
      dataUrl: 'data:image/png;base64,AAA',
      from: { x: 250, y: 250 },
      to: { x: 920, y: 30 }
    })
    // A fresh id per request is what lets the flyer component re-key and replay.
    expect(typeof request.value!.id).toBe('string')
    expect(request.value!.id.length).toBeGreaterThan(0)
  })

  it('falls back to the collapsed panels trigger when the inline Library toggle is absent', () => {
    // On a narrow header the panel strip collapses into one button; without this
    // fallback the ghost would silently never fly on small screens.
    place({ 'data-widget-id': 'w-2' }, { x: 0, y: 0, w: 200, h: 200 })
    place({ 'data-panel-toggle': 'panels' }, { x: 500, y: 100, w: 20, h: 20 })
    const { request, flyToLibrary } = useWidgetFly()

    expect(flyToLibrary({ widgetId: 'w-2', dataUrl: 'data:image/png;base64,BBB' })).toBe(true)
    expect(request.value!.to).toEqual({ x: 510, y: 110 })
  })

  it('skips a Library toggle that is present but unmeasurable, and takes the next selector', () => {
    // A hidden/zero-sized button still matches the selector, so measuring is the
    // only honest test of "can I land there".
    place({ 'data-widget-id': 'w-3' }, { x: 0, y: 0, w: 100, h: 100 })
    place({ 'data-panel-toggle': 'library' }, null)
    place({ 'data-panel-toggle': 'panels' }, { x: 600, y: 0, w: 10, h: 10 })
    const { request, flyToLibrary } = useWidgetFly()

    expect(flyToLibrary({ widgetId: 'w-3', dataUrl: 'data:image/png;base64,CCC' })).toBe(true)
    expect(request.value!.to).toEqual({ x: 605, y: 5 })
  })

  it('refuses when every candidate target is unmeasurable', () => {
    place({ 'data-widget-id': 'w-4' }, { x: 0, y: 0, w: 100, h: 100 })
    place({ 'data-panel-toggle': 'library' }, null)
    const { request, flyToLibrary } = useWidgetFly()

    expect(flyToLibrary({ widgetId: 'w-4', dataUrl: 'data:image/png;base64,DDD' })).toBe(false)
    expect(request.value).toBeNull()
  })

  it('refuses when the source box is missing or unmeasurable', () => {
    place({ 'data-panel-toggle': 'library' }, { x: 900, y: 10, w: 40, h: 40 })
    const { request, flyToLibrary } = useWidgetFly()

    // Never mounted (or already unmounted) — nothing to fly from.
    expect(flyToLibrary({ widgetId: 'gone', dataUrl: 'data:image/png;base64,EEE' })).toBe(false)
    expect(request.value).toBeNull()

    // Mounted but collapsed to nothing.
    place({ 'data-widget-id': 'w-5' }, null)
    expect(flyToLibrary({ widgetId: 'w-5', dataUrl: 'data:image/png;base64,EEE' })).toBe(false)
    expect(request.value).toBeNull()
  })

  it('refuses without a thumbnail', () => {
    place({ 'data-widget-id': 'w-6' }, { x: 0, y: 0, w: 100, h: 100 })
    place({ 'data-panel-toggle': 'library' }, { x: 900, y: 10, w: 40, h: 40 })
    const { request, flyToLibrary } = useWidgetFly()

    expect(flyToLibrary({ widgetId: 'w-6', dataUrl: '' })).toBe(false)
    expect(request.value).toBeNull()
  })

  it('honours reduced motion before touching the DOM', () => {
    setReducedMotion(true)
    place({ 'data-widget-id': 'w-7' }, { x: 0, y: 0, w: 100, h: 100 })
    place({ 'data-panel-toggle': 'library' }, { x: 900, y: 10, w: 40, h: 40 })
    const { request, flyToLibrary } = useWidgetFly()

    expect(flyToLibrary({ widgetId: 'w-7', dataUrl: 'data:image/png;base64,FFF' })).toBe(false)
    expect(request.value).toBeNull()
  })

  it('clearRequest retires a scheduled flight', () => {
    place({ 'data-widget-id': 'w-8' }, { x: 0, y: 0, w: 100, h: 100 })
    place({ 'data-panel-toggle': 'library' }, { x: 900, y: 10, w: 40, h: 40 })
    const { request, flyToLibrary, clearRequest } = useWidgetFly()

    flyToLibrary({ widgetId: 'w-8', dataUrl: 'data:image/png;base64,GGG' })
    expect(request.value).not.toBeNull()
    clearRequest()
    expect(request.value).toBeNull()
  })

  it('is one shared request: the flyer host reads what the widget wrote', () => {
    place({ 'data-widget-id': 'w-9' }, { x: 0, y: 0, w: 100, h: 100 })
    place({ 'data-panel-toggle': 'library' }, { x: 900, y: 10, w: 40, h: 40 })
    const widget = useWidgetFly()
    const host = useWidgetFly()

    widget.flyToLibrary({ widgetId: 'w-9', dataUrl: 'data:image/png;base64,HHH' })
    expect(host.request.value?.dataUrl).toBe('data:image/png;base64,HHH')
  })

  it('pulseTarget lights the Library toggle and turns it off again on its own', async () => {
    // Real timers: the composable schedules through window.setTimeout, and the
    // pulse must self-clear — a stuck `landing` leaves the header button glowing
    // for the rest of the session.
    const { landing, pulseTarget } = useWidgetFly()
    pulseTarget()
    expect(landing.value).toBe(true)
    await new Promise((r) => setTimeout(r, 200))
    expect(landing.value).toBe(true)
    await new Promise((r) => setTimeout(r, 500))
    expect(landing.value).toBe(false)
  })

  it('remembers which widgets have flown across composable instances', () => {
    // Module-scoped on purpose: WidgetView remounts (and every later version)
    // must not re-fly the same widget's ghost.
    const a = useWidgetFly()
    expect(a.hasFlown('flown-1')).toBe(false)
    a.markFlown('flown-1')
    expect(a.hasFlown('flown-1')).toBe(true)
    expect(useWidgetFly().hasFlown('flown-1')).toBe(true)
    expect(useWidgetFly().hasFlown('flown-2')).toBe(false)
  })
})
