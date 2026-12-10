import { describe, it, expect, beforeEach, vi } from 'vitest'

// Stub the persistence layer so removeWidget/clearWidgets' archiveWidget never
// touches IndexedDB and so we can keep the state mutations deterministic.
vi.mock('~/widgets/db', () => ({
  getWidgetRecord: vi.fn(async () => null),
  getWidgetState: vi.fn(async () => ({})),
  listWidgetData: vi.fn(async () => []),
  deleteWidgetRecord: vi.fn(async () => {}),
  saveToLibrary: vi.fn(async () => {}),
  getLibrary: vi.fn(async () => []),
  renameLibraryEntry: vi.fn(async () => {}),
  deleteLibraryEntry: vi.fn(async () => {}),
  createWidgetRecord: vi.fn(async () => {}),
  snapshotWidgetForRecycle: vi.fn(async () => null),
  restoreWidgetFromRecycle: vi.fn(async () => {}),
  // A rename writes the title onto the widget's record too (the registry's auto-title).
  setWidgetTitle: vi.fn(async () => {})
}))

import { useDashboards, normalize, migrate, SCHEMA_VERSION, createDefaultState, isDefaultLayout, loadWindowView, type PersistedState } from '~/composables/widgets/useDashboards'
import { createWidgetRecord } from '~/widgets/db'
import { presetAspect, TILE_PX } from '~/utils/dashboard/layout'
import { useLayoutChoreography } from '~/composables/widgets/useLayoutChoreography'
import { registerWidgetDataFlush } from '~/widgets/dataCollab/persistence'

// useState is module-global within this file, so tests assert deltas / target a
// freshly-added screen rather than relying on a pristine global store.
describe('useDashboards', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  it('addDashboard adds a new screen and activates it', () => {
    const { dashboards, activeId, addDashboard } = useDashboards()
    const before = dashboards.value.length
    const d = addDashboard()
    expect(dashboards.value.length).toBe(before + 1)
    expect(dashboards.value.some((x) => x.id === d.id)).toBe(true)
    expect(activeId.value).toBe(d.id)
    expect(d.widgets).toEqual([])
  })

  it('renameDashboard trims and sets the name (keeps old name when blank)', () => {
    const { addDashboard, renameDashboard } = useDashboards()
    const d = addDashboard()
    renameDashboard(d.id, '  My Screen  ')
    expect(d.name).toBe('My Screen')
    // Blank/whitespace-only falls back to the previous name.
    renameDashboard(d.id, '   ')
    expect(d.name).toBe('My Screen')
  })

  it('restores hidden placements on a locked screen in one undo step without changing geometry', async () => {
    const { addDashboard, dashboards, showHiddenWidgets, undo } = useDashboards()
    const screen = addDashboard()
    screen.widgets.push(
      { id: 'hidden-a', title: 'A', fx: 0.1, fy: 0.2, fw: 0.3, fh: 0.4, hidden: true, locked: true },
      { id: 'hidden-b', title: 'B', fx: 0.5, fy: 0.6, fw: 0.2, fh: 0.3, hidden: true, groupId: 'group' },
      { id: 'visible', title: 'Visible', fx: 0, fy: 0, fw: 0.1, fh: 0.1 }
    )
    screen.locked = true
    const before = structuredClone(screen.widgets.map(w => ({ ...w })))
    expect(showHiddenWidgets(screen.id)).toBe(2)
    expect(screen.widgets).toEqual(before.map(w => w.hidden ? { ...w, hidden: false } : w))
    // Repeated recovery must neither hide a widget again nor add an undo entry.
    expect(showHiddenWidgets(screen.id)).toBe(0)
    expect(await undo()).toBe(true)
    expect(dashboards.value.find(d => d.id === screen.id)?.widgets).toEqual(before)
  })

  it('restores only explicitly requested placements on the target screen', () => {
    const { addDashboard, showHiddenWidgets } = useDashboards()
    const first = addDashboard()
    const second = addDashboard()
    const placement = { id: 'same', title: 'Widget', fx: 0, fy: 0, fw: 0.3, fh: 0.3, hidden: true }
    first.widgets.push({ ...placement }, { ...placement, id: 'other' })
    second.widgets.push({ ...placement })
    expect(showHiddenWidgets(first.id, ['same', 'missing'])).toBe(1)
    expect(first.widgets.map(w => w.hidden)).toEqual([false, true])
    expect(second.widgets[0]!.hidden).toBe(true)
    expect(showHiddenWidgets(first.id, [])).toBe(0)
    expect(showHiddenWidgets('missing')).toBe(0)
  })

  it('updateDashboard sets name and tab icon, and clears the icon override', () => {
    const { addDashboard, updateDashboard } = useDashboards()
    const d = addDashboard()
    updateDashboard(d.id, { name: '  Tokyo  ', icon: '🗼' })
    expect(d.name).toBe('Tokyo')
    expect(d.icon).toBe('🗼')
    updateDashboard(d.id, { icon: undefined })
    expect(d.name).toBe('Tokyo')
    expect(d.icon).toBeUndefined()
  })

  it('addWidget pushes a widget with fractional geometry into the active screen', () => {
    const { addDashboard, addWidget, activeDashboard, setCanvasSize } = useDashboards()
    setCanvasSize(1000, 800)
    const d = addDashboard()
    expect(activeDashboard.value!.id).toBe(d.id)
    // addWidget returns the new widget's id (null when refused), so a caller can
    // address the box it just made.
    const newId = addWidget()
    expect(d.widgets.length).toBe(1)
    expect(newId).toBe(d.widgets[0]!.id)
    const w = d.widgets[0]!
    for (const f of [w.fx, w.fy, w.fw, w.fh]) {
      expect(typeof f).toBe('number')
      expect(f).toBeGreaterThanOrEqual(0)
      expect(f).toBeLessThanOrEqual(1)
    }
    expect(w.fw).toBeGreaterThan(0)
    expect(w.fh).toBeGreaterThan(0)
    expect(w.title).toBe('Widget 1')
  })

  it('addWidget numbers the placeholder from the highest existing one, not the count', async () => {
    const { addDashboard, addWidget, removeWidget, setCanvasSize } = useDashboards()
    setCanvasSize(1000, 800)
    const d = addDashboard()
    addWidget(d.id)
    const second = addWidget(d.id)!
    addWidget(d.id)
    expect(d.widgets.map((w) => w.title)).toEqual(['Widget 1', 'Widget 2', 'Widget 3'])

    // Deleting from the middle used to make the count hand out "Widget 3" twice.
    await removeWidget(d.id, second)
    addWidget(d.id)
    expect(d.widgets.map((w) => w.title)).toEqual(['Widget 1', 'Widget 3', 'Widget 4'])
  })

  it('addWidget ignores user-renamed widgets when numbering the next placeholder', () => {
    const { addDashboard, addWidget, updateWidget, setCanvasSize } = useDashboards()
    setCanvasSize(1000, 800)
    const d = addDashboard()
    const first = addWidget(d.id)!
    updateWidget(d.id, first, { title: 'BTC Price Chart' })
    addWidget(d.id)
    expect(d.widgets.map((w) => w.title)).toEqual(['BTC Price Chart', 'Widget 1'])
  })

  it('addWidget honors a size preset for content-shaped slots', () => {
    const { addDashboard, addWidget, activeDashboard, setCanvasSize } = useDashboards()
    setCanvasSize(1000, 800)
    const d = addDashboard()
    expect(activeDashboard.value!.id).toBe(d.id)
    expect(addWidget(d.id, { size: 'card' })).toBe(d.widgets[0]!.id)
    const w = d.widgets[0]!
    expect(w.fw).toBeCloseTo(0.28)
    expect(w.fh).toBeCloseTo(0.32)
  })

  it('arrangeWidgets applies a fractional layout, clamps, and skips group members', () => {
    const { addDashboard, addWidget, arrangeWidgets, setCanvasSize } = useDashboards()
    setCanvasSize(1000, 800)
    const d = addDashboard()
    d.allowXScroll = false
    d.allowYScroll = false
    addWidget(d.id)
    addWidget(d.id)
    addWidget(d.id)
    const [a, b, c] = d.widgets
    c!.groupId = 'g1' // member fractions are group-relative → must be skipped
    const cBefore = { fx: c!.fx, fy: c!.fy, fw: c!.fw, fh: c!.fh }
    const moved = arrangeWidgets(
      [
        { id: a!.id, fx: 0.01, fy: 0.02, fw: 0.6, fh: 0.6 },
        { id: b!.id, fx: 0.9, fy: 0, fw: 0.5, fh: 2 }, // oversized + out of bounds → clamped
        { id: c!.id, fx: 0, fy: 0, fw: 0.5, fh: 0.5 },
        { id: 'missing', fx: 0, fy: 0, fw: 0.5, fh: 0.5 }
      ],
      d.id
    )
    expect(moved).toBe(2)
    expect(a).toMatchObject({ fx: 0.01, fy: 0.02, fw: 0.6, fh: 0.6 })
    expect(b!.fh).toBe(1)
    expect(b!.fx).toBeCloseTo(0.5) // pulled back inside the viewport
    expect(b!.fy).toBe(0)
    expect(c).toMatchObject(cBefore) // untouched
  })

  it('arrangeWidgets { gapless } re-tiles the screen edge to edge from the request', () => {
    // What the Copilot uses: a model's fractions are INTENT, so an approximate,
    // gap-leaving, overlapping request still lands as a full-bleed composition.
    const { addDashboard, addWidget, arrangeWidgets, setCanvasSize } = useDashboards()
    setCanvasSize(1440, 800)
    const d = addDashboard()
    addWidget(d.id)
    addWidget(d.id)
    addWidget(d.id)
    const [a, b, c] = d.widgets
    const moved = arrangeWidgets(
      [
        // Deliberately sloppy: holes down the right edge and an overlap.
        { id: a!.id, fx: 0.02, fy: 0.02, fw: 0.5, fh: 0.5 },
        { id: b!.id, fx: 0.45, fy: 0.05, fw: 0.3, fh: 0.4 },
        { id: c!.id, fx: 0.05, fy: 0.6, fw: 0.4, fh: 0.3 }
      ],
      d.id,
      { gapless: true }
    )
    expect(moved).toBe(3)

    const boxes = [a!, b!, c!]
    // Full bleed: the union of the boxes covers the canvas on both axes.
    expect(Math.min(...boxes.map((w) => w.fx))).toBeLessThan(0.02)
    expect(Math.min(...boxes.map((w) => w.fy))).toBeLessThan(0.02)
    expect(Math.max(...boxes.map((w) => w.fx + w.fw))).toBeGreaterThan(0.98)
    expect(Math.max(...boxes.map((w) => w.fy + w.fh))).toBeGreaterThan(0.98)

    // No overlaps beyond the 1px border-merge seam the drag magnet also uses.
    const slack = 4 / 1440
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const p = boxes[i]!
        const q = boxes[j]!
        const overlapX = Math.min(p.fx + p.fw, q.fx + q.fw) - Math.max(p.fx, q.fx)
        const overlapY = Math.min(p.fy + p.fh, q.fy + q.fh) - Math.max(p.fy, q.fy)
        expect(Math.min(overlapX, overlapY)).toBeLessThan(slack)
      }
    }
  })

  it('publishes choreography marks so the canvas can animate a composition', () => {
    // The marks are what make an AI-composed screen read as an arrangement rather
    // than a jump. They are set by the STORE (WidgetBox only paints them), so this
    // is the wiring that can silently break without any test noticing.
    const { addDashboard, addWidget, arrangeWidgets, tidyLayout, setCanvasSize } = useDashboards()
    const { arriving, arranging, clearChoreography } = useLayoutChoreography()
    clearChoreography()
    setCanvasSize(1440, 800)
    const d = addDashboard()

    const first = addWidget(d.id)
    expect(arriving.value).toContain(first)

    addWidget(d.id)
    const [a, b] = d.widgets
    arrangeWidgets(
      [
        { id: a!.id, fx: 0.05, fy: 0.05, fw: 0.3, fh: 0.3 },
        { id: b!.id, fx: 0.5, fy: 0.5, fw: 0.3, fh: 0.3 }
      ],
      d.id
    )
    expect(arranging.value).toEqual([]) // a literal placement is not a composition
    expect(tidyLayout(d.id).moved).toBeGreaterThan(0)
    expect(arranging.value).toEqual(expect.arrayContaining([a!.id, b!.id]))
    clearChoreography()
  })

  it('tidyLayout refuses a screen the user arranged by hand, until it is composed again', () => {
    // The guard that stops the Copilot re-tiling somebody's own layout. Without it,
    // adding one widget to a hand-built screen silently rebuilds the whole thing.
    const { addDashboard, addWidget, applyAutoLayout, tidyLayout, updateWidget, setCanvasSize } = useDashboards()
    setCanvasSize(1440, 800)
    const d = addDashboard()
    addWidget(d.id)
    addWidget(d.id)
    const [a, b] = d.widgets

    // A fresh screen composes freely.
    expect(tidyLayout(d.id).skipped).toBe(false)

    // Renaming/locking is not arranging…
    updateWidget(d.id, a!.id, { title: 'Chart' })
    expect(d.handArranged).toBeFalsy()
    // …dragging is.
    updateWidget(d.id, a!.id, { fx: 0.2, fy: 0.2 })
    expect(d.handArranged).toBe(true)

    const pinned = { fx: b!.fx, fy: b!.fy, fw: b!.fw, fh: b!.fh }
    expect(tidyLayout(d.id)).toEqual({ moved: 0, skipped: true })
    expect(b).toMatchObject(pinned) // nothing moved

    // `force` is the explicit ask, and composing hands automatic tidying back.
    expect(tidyLayout(d.id, { force: true }).moved).toBeGreaterThan(0)
    expect(d.handArranged).toBe(false)
    expect(tidyLayout(d.id).skipped).toBe(false)

    // The toolbar's Arrange is the other way back: it clears the flag too.
    updateWidget(d.id, a!.id, { fw: 0.2 })
    expect(d.handArranged).toBe(true)
    applyAutoLayout('grid', d.id)
    expect(d.handArranged).toBe(false)

    // …even when it has nothing to move: a screen that already matches the
    // composition IS composed, and must not stay flagged as hand-arranged.
    updateWidget(d.id, a!.id, { fx: a!.fx })
    d.handArranged = true
    expect(applyAutoLayout('grid', d.id)).toBe(0)
    expect(d.handArranged).toBe(false)
  })

  it('a resize or a phone swap also counts as arranging the screen', () => {
    const { addDashboard, addWidget, resizeWidget, swapBoxes, tidyLayout, setCanvasSize } = useDashboards()
    setCanvasSize(1440, 800)

    const d1 = addDashboard()
    addWidget(d1.id)
    addWidget(d1.id)
    resizeWidget(d1.id, d1.widgets[0]!.id, 400, 300)
    expect(d1.handArranged).toBe(true)

    const d2 = addDashboard()
    addWidget(d2.id)
    addWidget(d2.id)
    tidyLayout(d2.id)
    expect(d2.handArranged).toBe(false)
    swapBoxes(d2.id, d2.widgets[0]!.id, d2.widgets[1]!.id)
    expect(d2.handArranged).toBe(true)
  })

  it('applyAutoLayout docks collapsed tiles along the top and tiles the widgets below', () => {
    const { addDashboard, addWidget, applyAutoLayout, updateWidget, setCanvasSize } = useDashboards()
    setCanvasSize(1000, 800)
    const d = addDashboard()
    for (let i = 0; i < 4; i++) addWidget(d.id)
    const [a, b, c, e] = d.widgets
    // Two tiles scattered mid-screen, as a user would leave them.
    updateWidget(d.id, a!.id, { tiled: true, fx: 0.6, fy: 0.5, fw: TILE_PX / 1000, fh: TILE_PX / 800 })
    updateWidget(d.id, b!.id, { tiled: true, fx: 0.2, fy: 0.7, fw: TILE_PX / 1000, fh: TILE_PX / 800 })

    expect(applyAutoLayout('auto', d.id)).toBeGreaterThan(0)
    // Reading order: b (left) is not above a, a is higher → a first.
    expect(a).toMatchObject({ tiled: true, fx: 0, fy: 0 })
    expect(a!.fw).toBeCloseTo(TILE_PX / 1000)
    expect(b!.fy).toBe(0)
    expect(b!.fx).toBeGreaterThan(a!.fx + a!.fw)
    const dockBottom = a!.fy + a!.fh
    for (const w of [c!, e!]) expect(w.fy).toBeGreaterThan(dockBottom)
  })

  it('applyAutoLayout arranges a screen of nothing but tiles', () => {
    const { addDashboard, addWidget, applyAutoLayout, updateWidget, setCanvasSize } = useDashboards()
    setCanvasSize(1000, 800)
    const d = addDashboard()
    addWidget(d.id)
    addWidget(d.id)
    for (const [i, w] of d.widgets.entries()) {
      updateWidget(d.id, w.id, { tiled: true, fx: 0.3 + i * 0.3, fy: 0.6, fw: TILE_PX / 1000, fh: TILE_PX / 800 })
    }
    expect(applyAutoLayout('auto', d.id)).toBe(2)
    expect(d.widgets.every((w) => w.fy === 0)).toBe(true)
  })

  it('tidyLayout fills the canvas with a single widget (applyAutoLayout refuses)', () => {
    // The toolbar tool leaves a one-box screen alone; the Copilot's tidy is what
    // stops a freshly generated widget sitting in a preset slot ringed by gaps.
    const { addDashboard, addWidget, applyAutoLayout, arrangeWidgets, tidyLayout, setCanvasSize } = useDashboards()
    setCanvasSize(1440, 800)
    const d = addDashboard()
    addWidget(d.id)
    const [only] = d.widgets
    arrangeWidgets([{ id: only!.id, fx: 0.05, fy: 0.05, fw: 0.3, fh: 0.3 }], d.id)
    expect(applyAutoLayout('auto', d.id)).toBe(0)
    expect(tidyLayout(d.id)).toEqual({ moved: 1, skipped: false })
    expect(only!.fw).toBeGreaterThan(0.98)
    expect(only!.fh).toBeGreaterThan(0.98)
  })

  it('applyAutoLayout tidies every top-level box into a full-bleed layout', async () => {
    const { dashboards, addDashboard, addWidget, applyAutoLayout, arrangeWidgets, setCanvasSize, canUndo, undo }
      = useDashboards()
    setCanvasSize(1440, 800)
    const d = addDashboard()
    addWidget(d.id)
    addWidget(d.id)
    addWidget(d.id)
    // A sloppy overlapping pile, plus a group box that must be arranged too.
    const [a, b, c] = d.widgets
    arrangeWidgets(
      [
        { id: a!.id, fx: 0.02, fy: 0.02, fw: 0.4, fh: 0.4 },
        { id: b!.id, fx: 0.1, fy: 0.1, fw: 0.4, fh: 0.4 },
        { id: c!.id, fx: 0.2, fy: 0.2, fw: 0.4, fh: 0.4 }
      ],
      d.id
    )
    d.groups = [{ id: 'g1', fx: 0.7, fy: 0.7, fw: 0.25, fh: 0.25, title: 'G', layout: 'group', memberIds: [] }]

    const before = { id: a!.id, fx: a!.fx, fy: a!.fy }
    const moved = applyAutoLayout('grid', d.id)
    expect(moved).toBe(4) // 3 widgets + the group box
    for (const box of [...d.widgets, ...d.groups]) {
      expect(box.fx).toBeGreaterThanOrEqual(-1e-9)
      expect(box.fy).toBeGreaterThanOrEqual(-1e-9)
      expect(box.fx + box.fw).toBeLessThanOrEqual(1 + 1e-6)
      expect(box.fy + box.fh).toBeLessThanOrEqual(1 + 1e-6)
    }
    // The whole canvas is covered (areas sum to ~1, seams aside).
    const area = [...d.widgets, ...d.groups].reduce((s, x) => s + x.fw * x.fh, 0)
    expect(area).toBeGreaterThan(0.98)
    expect(area).toBeLessThan(1.03)

    // One undo step puts the pile back. (undo swaps in a fresh state tree, so the
    // screen has to be looked up again rather than through the stale `d`.)
    expect(canUndo.value).toBe(true)
    expect(await undo()).toBe(true)
    const restored = dashboards.value.find((x) => x.id === d.id)!
    expect(restored.widgets.find((w) => w.id === before.id))
      .toMatchObject({ fx: before.fx, fy: before.fy })
  })

  it('applyAutoLayout leaves locked boxes and a locked screen alone', () => {
    const { addDashboard, addWidget, applyAutoLayout, arrangeWidgets, setCanvasSize } = useDashboards()
    setCanvasSize(1440, 800)
    const d = addDashboard()
    addWidget(d.id)
    addWidget(d.id)
    const [a, b] = d.widgets
    arrangeWidgets(
      [
        { id: a!.id, fx: 0, fy: 0, fw: 0.25, fh: 1 },
        { id: b!.id, fx: 0.3, fy: 0.3, fw: 0.3, fh: 0.3 }
      ],
      d.id
    )
    a!.locked = true
    const pinned = { fx: a!.fx, fy: a!.fy, fw: a!.fw, fh: a!.fh }
    expect(applyAutoLayout('auto', d.id)).toBe(1)
    expect(a).toMatchObject(pinned)
    expect(b!.fx).toBeGreaterThan(0.2) // packed into the free column beside it

    // A locked screen refuses outright.
    d.locked = true
    expect(applyAutoLayout('auto', d.id)).toBe(0)
  })

  it('applyAutoLayout includes board elements (images, videos, notes…) with widgets', () => {
    const { addDashboard, addWidget, addBoardElement, applyAutoLayout, arrangeWidgets, setCanvasSize }
      = useDashboards()
    setCanvasSize(1440, 800)
    const d = addDashboard()
    addWidget(d.id)
    const imgId = addBoardElement({ kind: 'image', src: 'https://cdn.example/a.png' }, d.id)!
    const vidId = addBoardElement({ kind: 'video', src: 'https://cdn.example/b.mp4' }, d.id)!
    const noteId = addBoardElement({ kind: 'note' }, d.id)!
    const [w] = d.widgets
    arrangeWidgets([{ id: w!.id, fx: 0.05, fy: 0.05, fw: 0.3, fh: 0.3 }], d.id)
    // Scatter board elements so Arrange has something to do.
    for (const [id, fx, fy] of [[imgId, 0.4, 0.1], [vidId, 0.5, 0.4], [noteId, 0.7, 0.6]] as const) {
      const el = d.boardElements!.find((e) => e.id === id)!
      Object.assign(el, { fx, fy, fw: 0.2, fh: 0.2 })
    }

    const moved = applyAutoLayout('grid', d.id)
    expect(moved).toBe(4) // 1 widget + 3 board elements
    const all = [w!, ...d.boardElements!]
    for (const box of all) {
      expect(box.fx).toBeGreaterThanOrEqual(-1e-9)
      expect(box.fy).toBeGreaterThanOrEqual(-1e-9)
      expect(box.fx + box.fw).toBeLessThanOrEqual(1 + 1e-6)
      expect(box.fy + box.fh).toBeLessThanOrEqual(1 + 1e-6)
    }
    const area = all.reduce((s, x) => s + x.fw * x.fh, 0)
    expect(area).toBeGreaterThan(0.98)
    expect(area).toBeLessThan(1.03)

    // Locked board elements stay put and act as obstacles.
    const img = d.boardElements!.find((e) => e.id === imgId)!
    const pinned = { fx: 0, fy: 0, fw: 0.25, fh: 1 }
    Object.assign(img, { ...pinned, locked: true })
    for (const el of d.boardElements!) {
      if (el.id !== imgId) Object.assign(el, { fx: 0.4, fy: 0.4, fw: 0.2, fh: 0.2 })
    }
    Object.assign(w!, { fx: 0.5, fy: 0.5, fw: 0.2, fh: 0.2 })
    expect(applyAutoLayout('auto', d.id)).toBeGreaterThan(0)
    expect(img).toMatchObject(pinned)
  })

  it('applyAutoLayout leaves a standing board alone and composes the widgets clear of it', () => {
    const { addDashboard, addWidget, applyAutoLayout, setCanvasSize } = useDashboards()
    setCanvasSize(1440, 800)
    const d = addDashboard()
    addWidget(d.id)
    addWidget(d.id)
    // A diagram over the first screen: boxes and a connector between them.
    d.boardElements = [
      { id: 'a', kind: 'rect', fx: 0.1, fy: 0.1, fw: 0.2, fh: 0.1 },
      { id: 'b', kind: 'rect', fx: 0.5, fy: 0.4, fw: 0.2, fh: 0.1 },
      { id: 'c', kind: 'arrow', fx: 0.3, fy: 0.15, fw: 0.2, fh: 0.3, from: { id: 'a' }, to: { id: 'b' } }
    ]
    const before = JSON.stringify(d.boardElements)
    for (const w of d.widgets) Object.assign(w, { fx: 0.2, fy: 0.2, fw: 0.2, fh: 0.2 })

    expect(applyAutoLayout('auto', d.id)).toBeGreaterThan(0)
    expect(JSON.stringify(d.boardElements)).toBe(before)
    // The widgets now sit right of the board, not on it.
    for (const w of d.widgets) expect(w.fx).toBeGreaterThanOrEqual(0.7)
  })

  it('swapBoxes trades the full rects of two free widgets (reflow arrange)', () => {
    const { addDashboard, addWidget, arrangeWidgets, swapBoxes, setCanvasSize } = useDashboards()
    setCanvasSize(1000, 800)
    const d = addDashboard()
    addWidget(d.id)
    addWidget(d.id)
    const [a, b] = d.widgets
    arrangeWidgets(
      [
        { id: a!.id, fx: 0, fy: 0, fw: 0.6, fh: 0.5 },
        { id: b!.id, fx: 0.6, fy: 0.5, fw: 0.4, fh: 0.3 }
      ],
      d.id
    )
    swapBoxes(d.id, a!.id, b!.id)
    expect(a).toMatchObject({ fx: 0.6, fy: 0.5, fw: 0.4, fh: 0.3 })
    expect(b).toMatchObject({ fx: 0, fy: 0, fw: 0.6, fh: 0.5 })
    // An individually locked box refuses the trade.
    b!.locked = true
    swapBoxes(d.id, a!.id, b!.id)
    expect(a).toMatchObject({ fx: 0.6, fy: 0.5, fw: 0.4, fh: 0.3 })
  })

  it('makeRoomFor keeps the dropped box put and shoves what it landed on aside', () => {
    const { addDashboard, addWidget, arrangeWidgets, makeRoomFor, setCanvasSize } = useDashboards()
    setCanvasSize(1000, 800)
    const d = addDashboard()
    addWidget(d.id)
    addWidget(d.id)
    const [a, b] = d.widgets
    // 'a' has just been dragged 100px into 'b' (the free drag lets it overlap).
    arrangeWidgets(
      [
        { id: a!.id, fx: 0.2, fy: 0, fw: 0.3, fh: 0.25 },
        { id: b!.id, fx: 0.4, fy: 0, fw: 0.3, fh: 0.25 }
      ],
      d.id
    )
    makeRoomFor(d.id, a!.id)

    // The drop stands exactly where the user released it…
    expect(a).toMatchObject({ fx: 0.2, fy: 0, fw: 0.3, fh: 0.25 })
    // …and its neighbour moved off it, keeping its size.
    expect(b!.fx * 1000).toBeCloseTo(499, 5)
    expect(b!.fw).toBe(0.3)
    expect(d.handArranged).toBe(true)
  })

  it('makeRoomFor never displaces a locked neighbour — the drop slides instead', () => {
    const { addDashboard, addWidget, arrangeWidgets, makeRoomFor, setCanvasSize } = useDashboards()
    setCanvasSize(1000, 800)
    const d = addDashboard()
    addWidget(d.id)
    addWidget(d.id)
    const [a, b] = d.widgets
    arrangeWidgets(
      [
        { id: a!.id, fx: 0.2, fy: 0, fw: 0.3, fh: 0.25 },
        { id: b!.id, fx: 0.4, fy: 0, fw: 0.3, fh: 0.25 }
      ],
      d.id
    )
    b!.locked = true
    makeRoomFor(d.id, a!.id)

    expect(b).toMatchObject({ fx: 0.4, fy: 0, fw: 0.3, fh: 0.25 })
    // Neither may be shoved, so the dropped box takes the nearest free spot.
    expect(a!.fx + a!.fw).toBeLessThanOrEqual(0.4 + 1e-6)
  })

  it('a floating window is neither shoved nor a reason to shove', () => {
    const { addDashboard, addWidget, arrangeWidgets, makeRoomFor, toggleWidgetFloating, raiseFloatingWidget, setCanvasSize } = useDashboards()
    setCanvasSize(1000, 800)
    const d = addDashboard()
    addWidget(d.id)
    addWidget(d.id)
    const [a, b] = d.widgets
    arrangeWidgets(
      [
        { id: a!.id, fx: 0.2, fy: 0, fw: 0.3, fh: 0.25 },
        { id: b!.id, fx: 0.4, fy: 0, fw: 0.3, fh: 0.25 }
      ],
      d.id
    )
    toggleWidgetFloating(d.id, b!.id)
    expect(b!.floating).toBe(true)
    expect(b!.floatZ).toBe(0)

    // Dropping the tile on top of the window leaves the window exactly where it is.
    makeRoomFor(d.id, a!.id)
    expect(a).toMatchObject({ fx: 0.2, fy: 0, fw: 0.3, fh: 0.25 })
    expect(b).toMatchObject({ fx: 0.4, fy: 0, fw: 0.3, fh: 0.25 })

    // Dropping the window itself rearranges nothing.
    b!.fx = 0.2
    makeRoomFor(d.id, b!.id)
    expect(a).toMatchObject({ fx: 0.2, fy: 0 })
    expect(b!.fx).toBe(0.2)

    // A second window stacks above the first; focusing the first brings it back.
    toggleWidgetFloating(d.id, a!.id)
    expect(a!.floatZ).toBe(1)
    raiseFloatingWidget(d.id, b!.id)
    expect(b!.floatZ!).toBeGreaterThan(a!.floatZ!)

    // Back to a tile first (the other box is still a window, so nothing is
    // shoved). Then the window lands back into the tiling on top of that tile.
    toggleWidgetFloating(d.id, a!.id)
    expect(a!.floating).toBeUndefined()
    expect(a!.fx).toBe(0.2)
    toggleWidgetFloating(d.id, b!.id)
    expect(b!.floating).toBeUndefined()
    expect(b).toMatchObject({ fx: 0.2, fy: 0, fw: 0.3, fh: 0.25 })
    // The tile that was underneath is the one that moves (shortest way out).
    expect(a!.fy).not.toBe(0)
  })

  it('makeRoomFor is a no-op on a locked screen and on a layout already clean', () => {
    const { addDashboard, addWidget, arrangeWidgets, makeRoomFor, setCanvasSize } = useDashboards()
    setCanvasSize(1000, 800)
    const d = addDashboard()
    addWidget(d.id)
    addWidget(d.id)
    const [a, b] = d.widgets
    arrangeWidgets(
      [
        { id: a!.id, fx: 0, fy: 0, fw: 0.3, fh: 0.25 },
        { id: b!.id, fx: 0.5, fy: 0, fw: 0.3, fh: 0.25 }
      ],
      d.id
    )
    makeRoomFor(d.id, a!.id)
    expect(b).toMatchObject({ fx: 0.5, fy: 0, fw: 0.3, fh: 0.25 })

    // Overlapping, but the screen is locked: nothing rearranges.
    b!.fx = 0.2
    d.locked = true
    makeRoomFor(d.id, a!.id)
    expect(b!.fx).toBe(0.2)
  })

  // ---- Phone layout ---------------------------------------------------------
  // The whole point of these: a screen edited on a handset must come back
  // unchanged on the desktop it was designed on.

  it('swapMobileOrder reorders the phone stack without moving a single canvas rect', () => {
    const { addDashboard, addWidget, arrangeWidgets, swapMobileOrder, setCanvasSize } = useDashboards()
    setCanvasSize(1000, 800)
    const d = addDashboard()
    addWidget(d.id)
    addWidget(d.id)
    const [a, b] = d.widgets
    arrangeWidgets(
      [
        { id: a!.id, fx: 0, fy: 0, fw: 0.6, fh: 0.5 },
        { id: b!.id, fx: 0.6, fy: 0.5, fw: 0.4, fh: 0.3 }
      ],
      d.id
    )
    const deskA = { fx: a!.fx, fy: a!.fy, fw: a!.fw, fh: a!.fh }
    const deskB = { fx: b!.fx, fy: b!.fy, fw: b!.fw, fh: b!.fh }

    swapMobileOrder(d.id, a!.id, b!.id)

    // The stack flipped…
    expect(d.mobileOrder).toEqual([b!.id, a!.id])
    // …and the desktop layout did not.
    expect(a).toMatchObject(deskA)
    expect(b).toMatchObject(deskB)
  })

  it('swapMobileOrder refuses on a locked screen and for an individually locked box', () => {
    const { addDashboard, addWidget, swapMobileOrder } = useDashboards()
    const d = addDashboard()
    addWidget(d.id)
    addWidget(d.id)
    const [a, b] = d.widgets

    b!.locked = true
    swapMobileOrder(d.id, a!.id, b!.id)
    expect(d.mobileOrder).toBeUndefined()

    b!.locked = false
    d.locked = true
    swapMobileOrder(d.id, a!.id, b!.id)
    expect(d.mobileOrder).toBeUndefined()
  })

  it('setMobileHeight writes only the phone height, and clears it on null', () => {
    const { addDashboard, addWidget, setMobileHeight, setCanvasSize } = useDashboards()
    setCanvasSize(1000, 800)
    const d = addDashboard()
    addWidget(d.id)
    const w = d.widgets[0]!
    const deskFh = w.fh

    setMobileHeight(d.id, w.id, 0.9)
    expect(w.mobileFh).toBe(0.9)
    expect(w.fh).toBe(deskFh) // the canvas fraction is untouched

    setMobileHeight(d.id, w.id, null)
    expect('mobileFh' in w).toBe(false)
    expect(w.fh).toBe(deskFh)
  })

  it('setMobileHeight refuses on a locked screen and for a locked widget', () => {
    const { addDashboard, addWidget, setMobileHeight } = useDashboards()
    const d = addDashboard()
    addWidget(d.id)
    const w = d.widgets[0]!

    w.locked = true
    setMobileHeight(d.id, w.id, 0.9)
    expect(w.mobileFh).toBeUndefined()

    w.locked = false
    d.locked = true
    setMobileHeight(d.id, w.id, 0.9)
    expect(w.mobileFh).toBeUndefined()
  })

  it('a phone arrangement survives widgets being added and removed', () => {
    const { addDashboard, addWidget, swapMobileOrder, setCanvasSize } = useDashboards()
    setCanvasSize(1000, 800)
    const d = addDashboard()
    addWidget(d.id)
    addWidget(d.id)
    const [a, b] = d.widgets
    swapMobileOrder(d.id, a!.id, b!.id)
    expect(d.mobileOrder).toEqual([b!.id, a!.id])

    // A third widget arrives; the saved pair keeps its order and the newcomer
    // is folded in on the next arrangement rather than resetting the stack.
    addWidget(d.id)
    const c = d.widgets[2]!
    swapMobileOrder(d.id, a!.id, c!.id)
    expect(d.mobileOrder).toEqual([b!.id, c!.id, a!.id])
  })

  // Board media inserted on a phone is content on that screen, so it holds a
  // slot in the stack like any box — otherwise the first swap between two
  // widgets would write a mobileOrder without it and shove every photo to the
  // bottom of the column.
  it('keeps board media in the phone stack when two widgets swap around it', () => {
    const { addDashboard, addWidget, addBoardElement, arrangeWidgets, swapMobileOrder, setCanvasSize } = useDashboards()
    setCanvasSize(1000, 800)
    const d = addDashboard()
    addWidget(d.id)
    addWidget(d.id)
    const [a, b] = d.widgets
    arrangeWidgets(
      [
        { id: a!.id, fx: 0, fy: 0, fw: 0.5, fh: 0.3 },
        { id: b!.id, fx: 0, fy: 0.7, fw: 0.5, fh: 0.3 }
      ],
      d.id
    )
    // The photo sits BETWEEN the two widgets on the canvas.
    const photoId = addBoardElement({ kind: 'image', at: { x: 250, y: 400 }, src: 'https://x/y.png' }, d.id)!
    const el = d.boardElements![0]!
    const desk = { fx: el.fx, fy: el.fy, fw: el.fw, fh: el.fh }

    swapMobileOrder(d.id, a!.id, b!.id)

    expect(d.mobileOrder).toEqual([b!.id, photoId, a!.id])
    // …and the annotation's canvas geometry is untouched, like every desktop rect.
    expect(el).toMatchObject(desk)
  })

  it('swaps a widget with a stacked board element, and refuses a decorative one', () => {
    const { addDashboard, addWidget, addBoardElement, swapMobileOrder, setCanvasSize } = useDashboards()
    setCanvasSize(1000, 800)
    const d = addDashboard()
    addWidget(d.id)
    const w = d.widgets[0]!
    const photoId = addBoardElement({ kind: 'image', at: { x: 500, y: 700 }, src: 'https://x/y.png' }, d.id)!
    const arrowId = addBoardElement({ kind: 'arrow', at: { x: 500, y: 750 } }, d.id)!

    swapMobileOrder(d.id, w.id, photoId)
    expect(d.mobileOrder).toEqual([photoId, w.id])

    // A bare arrow never joins the stack, so it is not a swap partner either.
    const before = [...d.mobileOrder!]
    swapMobileOrder(d.id, w.id, arrowId)
    expect(d.mobileOrder).toEqual(before)
  })

  it('addImageWidget creates a widget record backed by the image URL', async () => {
    vi.mocked(createWidgetRecord).mockClear()
    const { addDashboard, addImageWidget, setCanvasSize } = useDashboards()
    setCanvasSize(1000, 800)
    const d = addDashboard()

    const ok = await addImageWidget({
      title: 'Mood board.png',
      url: 'https://example.supabase.co/storage/v1/object/public/profile-posts/u/dashboard-media/mood.png',
      at: { x: 500, y: 400 }
    }, d.id)

    expect(ok).toBe(true)
    expect(d.widgets).toHaveLength(1)
    expect(d.widgets[0]!.title).toBe('Mood board')
    expect(createWidgetRecord).toHaveBeenCalledTimes(1)
    const [, versions, activeVersionId] = vi.mocked(createWidgetRecord).mock.calls[0]!
    expect(versions).toHaveLength(1)
    expect(activeVersionId).toBe(versions[0]!.id)
    expect(versions[0]!.code).toContain('https://example.supabase.co/storage/v1/object/public/profile-posts/u/dashboard-media/mood.png')
    expect(versions[0]!.code).not.toContain('data:image/')
  })

  it('createScreenWithWidgets makes a new active screen with code-backed, tiled widgets', async () => {
    vi.mocked(createWidgetRecord).mockClear()
    const { createScreenWithWidgets, dashboards, activeId, setCanvasSize } = useDashboards()
    setCanvasSize(1000, 800)
    const before = dashboards.value.length

    const id = await createScreenWithWidgets('BTC · Monitor', [
      { title: 'card', code: 'export async function render(ctx){}', prompt: 'p1' },
      { title: 'feed', code: 'export async function render(ctx){}' }
    ])

    expect(id).toBeTruthy()
    expect(dashboards.value.length).toBe(before + 1)
    const screen = dashboards.value.find((d) => d.id === id)!
    expect(screen.name).toBe('BTC · Monitor')
    expect(activeId.value).toBe(id)
    // One record per widget, each with its own active version carrying the code.
    expect(createWidgetRecord).toHaveBeenCalledTimes(2)
    expect(screen.widgets).toHaveLength(2)
    expect(screen.widgets.map((w) => w.title)).toEqual(['card', 'feed'])
    // Tiled: two widgets split the canvas into halves (fractions stay in 0..1).
    for (const w of screen.widgets) {
      for (const f of [w.fx, w.fy, w.fw, w.fh]) {
        expect(f).toBeGreaterThanOrEqual(0)
        expect(f).toBeLessThanOrEqual(1)
      }
    }
    expect(screen.widgets[0]!.fw).toBeCloseTo(0.5)
    expect(screen.widgets[1]!.fw).toBeCloseTo(0.5)
  })

  it('createScreenWithWidgets places a pre-created record by id without minting one', async () => {
    vi.mocked(createWidgetRecord).mockClear()
    const { createScreenWithWidgets, dashboards, setCanvasSize } = useDashboards()
    setCanvasSize(1000, 800)

    const id = await createScreenWithWidgets('Automations', [
      { title: 'Converted bot', existingWidgetId: 'bot-record-1' },
      { title: 'card', code: 'export async function render(ctx){}' }
    ])

    const screen = dashboards.value.find((d) => d.id === id)!
    expect(screen.widgets.map((w) => w.title)).toEqual(['Converted bot', 'card'])
    // The existing record keeps its id — that is what makes the migration idempotent.
    expect(screen.widgets[0]!.id).toBe('bot-record-1')
    // Only the code-carrying spec got a record written.
    expect(createWidgetRecord).toHaveBeenCalledTimes(1)
    expect(vi.mocked(createWidgetRecord).mock.calls[0]![0]).toBe(screen.widgets[1]!.id)
    expect(screen.widgets[0]!.fw).toBeCloseTo(0.5)
  })

  it('createScreenWithWidgets with reuse appends to the screen of that name and skips ids already placed', async () => {
    vi.mocked(createWidgetRecord).mockClear()
    const { createScreenWithWidgets, dashboards, activeId, setCanvasSize } = useDashboards()
    setCanvasSize(1000, 800)
    const first = await createScreenWithWidgets('Automations · reuse', [
      { title: 'A', existingWidgetId: 'reuse-a' }
    ], { reuse: true })
    const count = dashboards.value.length

    // Second run: A is already on the canvas, B is new — same screen, one more box.
    const second = await createScreenWithWidgets('Automations · reuse', [
      { title: 'A', existingWidgetId: 'reuse-a' },
      { title: 'B', existingWidgetId: 'reuse-b' }
    ], { reuse: true })
    expect(second).toBe(first)
    expect(dashboards.value.length).toBe(count)
    const screen = dashboards.value.find((d) => d.id === first)!
    expect(screen.widgets.map((w) => w.id)).toEqual(['reuse-a', 'reuse-b'])
    expect(activeId.value).toBe(first)
    // The newcomer took a free slot, not a tile over the existing box.
    const [a, b] = screen.widgets
    expect(a!.fx === b!.fx && a!.fy === b!.fy).toBe(false)
    expect(createWidgetRecord).not.toHaveBeenCalled()

    // Nothing new to place → the existing screen's id, untouched.
    const third = await createScreenWithWidgets('Automations · reuse', [
      { title: 'B', existingWidgetId: 'reuse-b' }
    ], { reuse: true })
    expect(third).toBe(first)
    expect(screen.widgets).toHaveLength(2)

    // A record the user moved to ANOTHER screen is left there.
    const { addDashboard } = useDashboards()
    const elsewhere = addDashboard()
    elsewhere.widgets.push({ id: 'reuse-c', title: 'C', fx: 0, fy: 0, fw: 0.5, fh: 0.5 })
    await createScreenWithWidgets('Automations · reuse', [{ title: 'C', existingWidgetId: 'reuse-c' }], { reuse: true })
    expect(screen.widgets).toHaveLength(2)
  })

  it('createScreenWithWidgets without reuse always makes a new screen, even for a repeated name', async () => {
    const { createScreenWithWidgets, dashboards } = useDashboards()
    const a = await createScreenWithWidgets('Twice', [{ title: 'x', existingWidgetId: 'twice-1' }])
    const b = await createScreenWithWidgets('Twice', [{ title: 'y', existingWidgetId: 'twice-2' }])
    expect(a).not.toBe(b)
    expect(dashboards.value.filter((d) => d.name === 'Twice')).toHaveLength(2)
  })

  it('createScreenWithWidgets is a no-op with an empty list', async () => {
    const { createScreenWithWidgets, dashboards } = useDashboards()
    const before = dashboards.value.length
    const id = await createScreenWithWidgets('Empty', [])
    expect(id).toBeNull()
    expect(dashboards.value.length).toBe(before)
  })

  it('updateWidget merges a patch onto the targeted widget', () => {
    const { addDashboard, addWidget, setCanvasSize, updateWidget } = useDashboards()
    setCanvasSize(1000, 800)
    const d = addDashboard()
    addWidget()
    const w = d.widgets[0]!
    updateWidget(d.id, w.id, { title: 'Renamed', fx: 0.5 })
    expect(w.title).toBe('Renamed')
    expect(w.fx).toBe(0.5)
  })

  it('removeWidget removes the widget from the screen after its backup completes', async () => {
    const { addDashboard, addWidget, setCanvasSize, removeWidget } = useDashboards()
    setCanvasSize(1000, 800)
    const d = addDashboard()
    addWidget()
    const w = d.widgets[0]!
    expect(d.widgets.length).toBe(1)
    expect(await removeWidget(d.id, w.id)).toBe(true)
    expect(d.widgets.length).toBe(0)
  })

  it('keeps a placement when a confirmed action is cancelled while its durability barrier is pending', async () => {
    const api = useDashboards()
    const d = api.addDashboard()
    const id = api.addWidget(d.id)!
    let finish!: () => void
    const gate = new Promise<void>(resolve => { finish = resolve })
    const unregister = registerWidgetDataFlush(id, () => gate)
    let current = true
    try {
      const closing = api.removeWidget(d.id, id, { assertCurrent() { if (!current) throw new Error('Action cancelled') } })
      expect(d.widgets.map(widget => widget.id)).toEqual([id])
      current = false
      finish()
      expect(await closing).toBe(false)
      expect(d.widgets.map(widget => widget.id)).toEqual([id])
    } finally { unregister() }
  })

  it('keeps every placement when any clear-screen backup fails', async () => {
    const api = useDashboards()
    const d = api.addDashboard()
    const ids = [api.addWidget(d.id)!, api.addWidget(d.id)!]
    const unregister = registerWidgetDataFlush(ids[0]!, async () => { throw new Error('Disk unavailable') })
    try {
      expect(await api.clearWidgets(d.id)).toBe(false)
      expect(d.widgets.map(widget => widget.id)).toEqual(ids)
    } finally { unregister() }
  })

  it('checks cancellation after every clear-screen backup settles before touching the layout', async () => {
    const api = useDashboards()
    const d = api.addDashboard()
    const id = api.addWidget(d.id)!
    let finish!: () => void
    const gate = new Promise<void>(resolve => { finish = resolve })
    const unregister = registerWidgetDataFlush(id, () => gate)
    let current = true
    try {
      const clearing = api.clearWidgets(d.id, { assertCurrent() { if (!current) throw new Error('Action cancelled') } })
      expect(d.widgets).toHaveLength(1)
      current = false
      finish()
      expect(await clearing).toBe(false)
      expect(d.widgets.map(widget => widget.id)).toEqual([id])
    } finally { unregister() }
  })

  it('toggleLock flips the dashboard lock and blocks mutations while locked', async () => {
    const { addDashboard, addWidget, setCanvasSize, toggleLock, clearWidgets } = useDashboards()
    setCanvasSize(1000, 800)
    const d = addDashboard()
    addWidget()
    expect(!!d.locked).toBe(false)

    toggleLock(d.id)
    expect(d.locked).toBe(true)
    // Locked: addWidget refuses (null, not an id) and clearWidgets is a no-op.
    expect(addWidget(d.id)).toBeNull()
    expect(await clearWidgets(d.id)).toBe(false)
    expect(d.widgets.length).toBe(1)

    toggleLock(d.id)
    expect(d.locked).toBe(false)
  })

  it('toggleAllowXScroll and toggleAllowYScroll flip per-screen scroll flags', () => {
    const { addDashboard, toggleAllowXScroll, toggleAllowYScroll } = useDashboards()
    const d = addDashboard()
    // Unset means on. The first toggle is what turns an axis off.
    expect(d.allowXScroll).toBeUndefined()
    expect(d.allowYScroll).toBeUndefined()

    toggleAllowXScroll(d.id)
    expect(d.allowXScroll).toBe(false)
    toggleAllowXScroll(d.id)
    expect(d.allowXScroll).toBe(true)

    toggleAllowYScroll(d.id)
    expect(d.allowYScroll).toBe(false)
    toggleAllowYScroll(d.id)
    expect(d.allowYScroll).toBe(true)
  })

  it('zooms the canvas in steps, within range, without an undo step', async () => {
    const { addDashboard, addWidget, setCanvasSize, zoomCanvas, resetCanvasZoom, undo } = useDashboards()
    setCanvasSize(1000, 800)
    const d = addDashboard()
    const widget = addWidget(d.id)!

    expect(d.zoom).toBeUndefined()
    zoomCanvas(-1, d.id)
    expect(d.zoom).toBe(0.9)
    for (let i = 0; i < 20; i++) zoomCanvas(-1, d.id)
    expect(d.zoom).toBe(0.1)
    for (let i = 0; i < 60; i++) zoomCanvas(1, d.id)
    expect(d.zoom).toBe(4)

    resetCanvasZoom(d.id)
    expect(d.zoom).toBe(1)

    // Zooming is looking, not editing: ⌘Z after it undoes the last thing BUILT.
    await undo()
    const after = useDashboards().dashboards.value.find((x) => x.id === d.id)!
    expect(after.widgets.find((w) => w.id === widget)).toBeUndefined()
  })

  // Zoom is a view transform, so "the canvas" a new box is placed on, or an
  // arrangement fills, is what the screen SHOWS: twice the 100% area at 50%.
  describe('at canvas zoom', () => {
    it('places a new widget in the space a zoomed-out screen shows, instead of splitting', () => {
      const { addDashboard, addWidget, setCanvasSize } = useDashboards()
      setCanvasSize(1000, 800)
      const d = addDashboard()
      d.zoom = 0.5
      // The whole 100% area is taken — at 100% the only way in is a split.
      d.widgets.push({ id: 'full', title: 'Full', fx: 0, fy: 0, fw: 1, fh: 1, locked: false })

      const id = addWidget(d.id)!
      const added = d.widgets.find((w) => w.id === id)!
      const full = d.widgets.find((w) => w.id === 'full')!
      expect(full).toMatchObject({ fx: 0, fy: 0, fw: 1, fh: 1 })
      // Beside or below it, inside the 0..2 canvas the screen shows.
      expect(added.fx >= 1 - 1e-6 || added.fy >= 1 - 1e-6).toBe(true)
      expect(added.fx + added.fw).toBeLessThanOrEqual(2 + 1e-6)
      expect(added.fy + added.fh).toBeLessThanOrEqual(2 + 1e-6)
    })

    it('still makes room by splitting when the zoomed canvas is full — and keeps the split', () => {
      const { addDashboard, addWidget, setCanvasSize } = useDashboards()
      setCanvasSize(1000, 800)
      const d = addDashboard()
      d.zoom = 0.5
      d.widgets.push({ id: 'full', title: 'Full', fx: 0, fy: 0, fw: 2, fh: 2, locked: false })

      const id = addWidget(d.id)!
      const full = d.widgets.find((w) => w.id === 'full')!
      const added = d.widgets.find((w) => w.id === id)!
      // Halved on its long axis (1000×2 wide vs 800×2 tall → width), written back
      // to the real widget rather than to a zoomed copy.
      expect(full.fw).toBeCloseTo(1, 6)
      expect(full.fh).toBeCloseTo(2, 6)
      expect(added).toMatchObject({ fx: 1, fy: 0 })
      expect(added.fw).toBeCloseTo(1, 6)
      expect(added.fh).toBeCloseTo(2, 6)
    })

    it('keeps a new widget on the visible quarter of a zoomed-in screen', () => {
      const { addDashboard, addWidget, setCanvasSize } = useDashboards()
      setCanvasSize(1000, 800)
      const d = addDashboard()
      d.zoom = 2
      const id = addWidget(d.id)
      const added = d.widgets.find((w) => w.id === id)!
      expect(added.fx + added.fw).toBeLessThanOrEqual(0.5 + 1e-6)
      expect(added.fy + added.fh).toBeLessThanOrEqual(0.5 + 1e-6)
    })

    it('arranges into the whole zoomed-out canvas', () => {
      const { addDashboard, applyAutoLayout, setCanvasSize } = useDashboards()
      setCanvasSize(1000, 800)
      const d = addDashboard()
      d.zoom = 0.5
      d.widgets.push(
        { id: 'a', title: 'A', fx: 0.05, fy: 0.05, fw: 0.3, fh: 0.3, locked: false },
        { id: 'b', title: 'B', fx: 0.4, fy: 0.1, fw: 0.3, fh: 0.3, locked: false }
      )
      applyAutoLayout('auto', d.id)
      const right = Math.max(...d.widgets.map((w) => w.fx + w.fw))
      const bottom = Math.max(...d.widgets.map((w) => w.fy + w.fh))
      expect(right).toBeCloseTo(2, 2)
      expect(bottom).toBeCloseTo(2, 2)
    })
  })

  it('zooms a locked screen — looking closer is not an edit', () => {
    const { addDashboard, toggleLock, zoomCanvas } = useDashboards()
    const d = addDashboard()
    toggleLock(d.id)
    zoomCanvas(1, d.id)
    expect(d.zoom).toBe(1.1)
  })

  it('clearWidgets empties an unlocked screen after its backups complete', async () => {
    const { addDashboard, addWidget, setCanvasSize, clearWidgets } = useDashboards()
    setCanvasSize(1000, 800)
    const d = addDashboard()
    addWidget()
    addWidget()
    expect(d.widgets.length).toBe(2)
    expect(await clearWidgets(d.id)).toBe(true)
    expect(d.widgets.length).toBe(0)
  })
})

describe('useDashboards — groups', () => {
  beforeEach(() => localStorage.clear())

  function screenWithWidgets(n: number) {
    const api = useDashboards()
    api.setCanvasSize(1000, 800)
    const d = api.addDashboard()
    for (let i = 0; i < n; i++) api.addWidget(d.id)
    return { api, d }
  }

  it('createGroup bundles ≥2 widgets, tags them, and seeds a group box', () => {
    const { api, d } = screenWithWidgets(2)
    const ids = d.widgets.map((w) => w.id)
    const gid = api.createGroup(ids, d.id)
    expect(gid).toBeTruthy()
    expect(d.groups?.length).toBe(1)
    const g = d.groups![0]!
    expect(g.memberIds).toEqual(ids)
    expect(g.layout).toBe('tabs')
    expect(g.activeWidgetId).toBe(ids[0])
    // Members are tagged and given content-relative tile geometry (0..1).
    for (const w of d.widgets) {
      expect(w.groupId).toBe(gid)
      expect(w.fw).toBeGreaterThan(0)
      expect(w.fw).toBeLessThanOrEqual(1)
    }
  })

  it('refuses to group fewer than two widgets', () => {
    const { api, d } = screenWithWidgets(1)
    expect(api.createGroup([d.widgets[0]!.id], d.id)).toBeNull()
    expect(d.groups?.length ?? 0).toBe(0)
  })

  it('addWidget after grouping ignores members for placement and stays in-bounds', () => {
    const { api, d } = screenWithWidgets(2)
    api.createGroup(d.widgets.map((w) => w.id), d.id)
    api.addWidget(d.id)
    const free = d.widgets.find((w) => !w.groupId)!
    expect(free).toBeTruthy()
    expect(free.fx).toBeGreaterThanOrEqual(0)
    expect(free.fx + free.fw).toBeLessThanOrEqual(1.0001)
  })

  it('addToGroup adds a free widget; removeFromGroup releases it back to the canvas', () => {
    const { api, d } = screenWithWidgets(3)
    const [a, b, c] = d.widgets.map((w) => w.id)
    const gid = api.createGroup([a!, b!], d.id)!
    api.addToGroup(gid, c!, d.id)
    expect(d.groups![0]!.memberIds).toContain(c)
    expect(d.widgets.find((w) => w.id === c)!.groupId).toBe(gid)

    api.removeFromGroup(gid, c!, d.id)
    const released = d.widgets.find((w) => w.id === c)!
    expect(released.groupId).toBeUndefined()
    expect(d.groups![0]!.memberIds).not.toContain(c)
  })

  it('removeFromGroup auto-ungroups when only one member would remain', () => {
    const { api, d } = screenWithWidgets(2)
    const [a, b] = d.widgets.map((w) => w.id)
    const gid = api.createGroup([a!, b!], d.id)!
    api.removeFromGroup(gid, a!, d.id)
    // Group dissolved; both widgets back on the canvas, none grouped.
    expect(d.groups?.length ?? 0).toBe(0)
    expect(d.widgets.every((w) => !w.groupId)).toBe(true)
  })

  it('ungroup dissolves the group but keeps the widgets', () => {
    const { api, d } = screenWithWidgets(2)
    const gid = api.createGroup(d.widgets.map((w) => w.id), d.id)!
    api.ungroup(gid, d.id)
    expect(d.groups?.length ?? 0).toBe(0)
    expect(d.widgets.length).toBe(2)
    expect(d.widgets.every((w) => !w.groupId)).toBe(true)
  })

  it("createGroup with layout 'group' preserves each member's relative position", () => {
    const { api, d } = screenWithWidgets(2)
    const [a, b] = d.widgets
    // Put them at known canvas positions side by side.
    a!.fx = 0.1; a!.fy = 0.1; a!.fw = 0.2; a!.fh = 0.2
    b!.fx = 0.3; b!.fy = 0.1; b!.fw = 0.2; b!.fh = 0.2
    const gid = api.createGroup([a!.id, b!.id], d.id, 'group')!
    const g = d.groups!.find((x) => x.id === gid)!
    expect(g.layout).toBe('group')
    // Group box = bounding box (x:0.1..0.5, y:0.1..0.3).
    expect(g.fx).toBeCloseTo(0.1)
    expect(g.fw).toBeCloseTo(0.4)
    // Member A is at the box's left edge; B starts halfway across (0.2/0.4).
    expect(a!.fx).toBeCloseTo(0)
    expect(b!.fx).toBeCloseTo(0.5)
    expect(a!.fw).toBeCloseTo(0.5)
  })

  it('setGroupLayout switches a Join between tabs and mosaic', () => {
    const { api, d } = screenWithWidgets(2)
    const gid = api.createGroup(d.widgets.map((w) => w.id), d.id, 'tabs')!
    api.setGroupLayout(gid, 'mosaic', d.id)
    expect(d.groups![0]!.layout).toBe('mosaic')
  })

  it('removeGroup drops the group and its member widgets after their backups complete', async () => {
    const { api, d } = screenWithWidgets(2)
    const gid = api.createGroup(d.widgets.map((w) => w.id), d.id)!
    expect(await api.removeGroup(gid, d.id)).toBe(true)
    expect(d.groups?.length ?? 0).toBe(0)
    expect(d.widgets.length).toBe(0)
  })

  it('removeWidget on a member updates the group (auto-ungroup at one)', async () => {
    const { api, d } = screenWithWidgets(3)
    const ids = d.widgets.map((w) => w.id)
    api.createGroup(ids, d.id)
    await api.removeWidget(d.id, ids[0]!)
    expect(d.groups![0]!.memberIds).toEqual([ids[1], ids[2]])
    // Down to two members → remove another → auto-ungroup.
    await api.removeWidget(d.id, ids[1]!)
    expect(d.groups?.length ?? 0).toBe(0)
  })
})

describe('useDashboards — workspaces', () => {
  beforeEach(() => localStorage.clear())

  it('addWorkspace creates a workspace with one empty screen and activates it', () => {
    const { workspaces, activeWorkspaceId, activeWorkspace, dashboards, addWorkspace } =
      useDashboards()
    const before = workspaces.value.length
    const ws = addWorkspace()
    expect(workspaces.value.length).toBe(before + 1)
    expect(activeWorkspaceId.value).toBe(ws.id)
    expect(activeWorkspace.value.id).toBe(ws.id)
    // Fresh workspace starts with exactly one empty screen, and the
    // dashboards/activeId proxy now points at it.
    expect(dashboards.value.length).toBe(1)
    expect(dashboards.value[0]!.widgets).toEqual([])
    expect(ws.activeDashboardId).toBe(dashboards.value[0]!.id)
  })

  it('screens are isolated per workspace through the dashboards proxy', () => {
    const api = useDashboards()
    api.setCanvasSize(1000, 800)
    const a = api.addWorkspace()
    api.addWidget() // into workspace a's only screen
    expect(api.dashboards.value[0]!.widgets.length).toBe(1)

    const b = api.addWorkspace()
    // The new workspace gets its own single empty screen, not a's.
    expect(api.activeWorkspaceId.value).toBe(b.id)
    expect(api.dashboards.value.length).toBe(1)
    expect(api.dashboards.value[0]!.widgets.length).toBe(0)

    // Switching back to a leaves its screens/widgets intact.
    api.setActiveWorkspace(a.id)
    expect(api.dashboards.value[0]!.widgets.length).toBe(1)
  })

  it('renameWorkspace trims and sets the name (keeps old name when blank)', () => {
    const { addWorkspace, renameWorkspace, workspaces } = useDashboards()
    const ws = addWorkspace()
    renameWorkspace(ws.id, '  Trading  ')
    const stored = () => workspaces.value.find((w) => w.id === ws.id)!
    expect(stored().name).toBe('Trading')
    renameWorkspace(ws.id, '   ')
    expect(stored().name).toBe('Trading')
  })

  it('removeWorkspace deletes it and activates a neighbor; never removes the last one', () => {
    const { workspaces, activeWorkspaceId, addWorkspace, removeWorkspace } = useDashboards()
    const a = addWorkspace()
    const b = addWorkspace()
    expect(activeWorkspaceId.value).toBe(b.id)
    removeWorkspace(b.id)
    expect(workspaces.value.some((w) => w.id === b.id)).toBe(false)
    // Active falls back to the previous neighbor.
    expect(activeWorkspaceId.value).toBe(a.id)

    // Collapse down to a single workspace, then prove it can't be removed.
    while (workspaces.value.length > 1) {
      removeWorkspace(workspaces.value[workspaces.value.length - 1]!.id)
    }
    const lastId = workspaces.value[0]!.id
    removeWorkspace(lastId)
    expect(workspaces.value.length).toBe(1)
    expect(workspaces.value[0]!.id).toBe(lastId)
  })

  it('undo reverts and redo re-applies the last change (async)', async () => {
    const { dashboards, addDashboard, undo, redo } = useDashboards()
    const before = dashboards.value.length
    addDashboard() // snapshots, then adds a screen
    expect(dashboards.value.length).toBe(before + 1)
    expect(await undo()).toBe(true)
    expect(dashboards.value.length).toBe(before)
    expect(await redo()).toBe(true)
    expect(dashboards.value.length).toBe(before + 1)
  })

  it('scopes undo history per workspace: an explicit switch resets it (#41)', () => {
    const { addWorkspace, setActiveWorkspace, addDashboard, canUndo } = useDashboards()
    const a = addWorkspace()
    addWorkspace() // active is now this second workspace
    addDashboard() // an edit within the active workspace pushes an undo entry
    expect(canUndo.value).toBe(true)
    // Switching to a different, pre-existing workspace resets, so undo can't reach
    // across the switch.
    setActiveWorkspace(a.id)
    expect(canUndo.value).toBe(false)
  })

  it('undo stays in the workspace the snapshot was taken in (self-consistent) (#41)', async () => {
    const { addWorkspace, addDashboard, activeWorkspaceId, undo } = useDashboards()
    const a = addWorkspace()
    expect(activeWorkspaceId.value).toBe(a.id)
    addDashboard() // snapshot captured with activeWorkspaceId === a
    expect(await undo()).toBe(true)
    // undo restores the whole blob incl. activeWorkspaceId, so you don't jump away.
    expect(activeWorkspaceId.value).toBe(a.id)
  })

  it("adopts another tab's workspaces blob on a storage event (#40)", () => {
    const api = useDashboards()
    const blob = {
      schemaVersion: 1,
      workspaces: [
        { id: 'ext-ws', name: 'External', dashboards: [{ id: 'ext-d', name: 'S', widgets: [] }], activeDashboardId: 'ext-d' }
      ],
      activeWorkspaceId: 'ext-ws'
    }
    // Simulate another tab writing the workspaces blob to localStorage.
    window.dispatchEvent(
      new StorageEvent('storage', { key: 'nexow:workspaces:v1', newValue: JSON.stringify(blob) })
    )
    // This tab converges on the incoming blob instead of silently diverging.
    expect(api.activeWorkspaceId.value).toBe('ext-ws')
    expect(api.workspaces.value.some((w) => w.id === 'ext-ws')).toBe(true)
  })
})

describe('useDashboards — normalize / migrate (#26, #46, #61)', () => {
  it('createDefaultState boots two workspaces and three screens in the first', () => {
    const state = createDefaultState()
    expect(state.workspaces).toHaveLength(2)
    expect(state.workspaces[0]!.name).toBe('Workspace 1')
    expect(state.workspaces[1]!.name).toBe('Workspace 2')
    expect(state.workspaces[0]!.dashboards.map((d) => d.name)).toEqual(['Screen 1', 'Screen 2', 'Screen 3'])
    expect(state.workspaces[1]!.dashboards.map((d) => d.name)).toEqual(['Screen 1'])
    expect(state.activeWorkspaceId).toBe(state.workspaces[0]!.id)
    expect(isDefaultLayout(state.workspaces)).toBe(true)
  })

  it('isDefaultLayout rejects renamed screens or placed widgets', () => {
    const state = createDefaultState()
    expect(isDefaultLayout(state.workspaces)).toBe(true)
    state.workspaces[0]!.dashboards[0]!.name = 'Overview'
    expect(isDefaultLayout(state.workspaces)).toBe(false)
  })

  it('migrate stamps the current schemaVersion', () => {
    const out = migrate({ workspaces: [], activeWorkspaceId: 'x' })
    expect(out.schemaVersion).toBe(SCHEMA_VERSION)
  })

  it('normalize gives a workspace with no screens a default screen + valid active id', () => {
    const state: PersistedState = {
      workspaces: [{ id: 'w1', name: 'W', dashboards: [], activeDashboardId: 'gone' }],
      activeWorkspaceId: 'w1'
    }
    const out = normalize(state)
    expect(out.workspaces[0]!.dashboards.length).toBeGreaterThanOrEqual(1)
    expect(out.workspaces[0]!.dashboards.some((d) => d.id === out.workspaces[0]!.activeDashboardId)).toBe(true)
  })

  it('normalize repoints a dangling activeDashboardId to the first screen', () => {
    const state: PersistedState = {
      workspaces: [{ id: 'w1', name: 'W', dashboards: [{ id: 'd1', name: 'S', widgets: [] }], activeDashboardId: 'nope' }],
      activeWorkspaceId: 'w1'
    }
    expect(normalize(state).workspaces[0]!.activeDashboardId).toBe('d1')
  })

  it('normalize repoints a dangling activeWorkspaceId', () => {
    const state: PersistedState = {
      workspaces: [{ id: 'w1', name: 'W', dashboards: [{ id: 'd1', name: 'S', widgets: [] }], activeDashboardId: 'd1' }],
      activeWorkspaceId: 'missing'
    }
    expect(normalize(state).activeWorkspaceId).toBe('w1')
  })
})

// A remote/cross-tab blob arriving MID-GESTURE used to be dropped outright — and since
// layoutSync had already recorded the remote rev as seen, the next local push would win
// the CAS with a tree that never contained the peer's change, erasing it account-wide.
// The repaired contract: park the blob, replay it when the gesture settles, and overlay
// the frames the gesture itself moved so BOTH sides survive.
describe('useDashboards — gesture-deferred adoption', () => {
  it('parks an adoption during a drag and replays it with the drag overlaid', () => {
    const api = useDashboards()
    const base = {
      schemaVersion: 1,
      workspaces: [{
        id: 'g-ws',
        name: 'G',
        dashboards: [{
          id: 'g-d',
          name: 'S',
          widgets: [
            { id: 'wA', fx: 0.1, fy: 0.1, fw: 0.2, fh: 0.2, title: 'A' },
            { id: 'wB', fx: 0.5, fy: 0.5, fw: 0.2, fh: 0.2, title: 'B' }
          ]
        }],
        activeDashboardId: 'g-d'
      }],
      activeWorkspaceId: 'g-ws'
    }
    window.dispatchEvent(
      new StorageEvent('storage', { key: 'nexow:workspaces:v1', newValue: JSON.stringify(base) })
    )
    expect(api.workspaces.value.some((w) => w.id === 'g-ws')).toBe(true)

    // A drag starts and moves widget A.
    api.beginGesture()
    const wA = api.workspaces.value.find((w) => w.id === 'g-ws')!.dashboards[0]!.widgets.find((w) => w.id === 'wA')!
    wA.fx = 0.3
    wA.fy = 0.4

    // Mid-drag, a peer (other tab/device) adds widget C — its blob has A at the OLD spot.
    const remote = JSON.parse(JSON.stringify(base)) as typeof base
    remote.workspaces[0]!.dashboards[0]!.widgets.push({ id: 'wC', fx: 0.7, fy: 0.7, fw: 0.2, fh: 0.2, title: 'C' })
    window.dispatchEvent(
      new StorageEvent('storage', { key: 'nexow:workspaces:v1', newValue: JSON.stringify(remote) })
    )

    // Deferred, not applied: the drag isn't yanked, C hasn't appeared yet.
    let d = api.workspaces.value.find((w) => w.id === 'g-ws')!.dashboards[0]!
    expect(d.widgets.some((w) => w.id === 'wC')).toBe(false)
    expect(d.widgets.find((w) => w.id === 'wA')!.fx).toBeCloseTo(0.3)

    // Drag ends → the parked blob lands, with the gesture's frames overlaid: the
    // peer's new widget AND the local drag both survive.
    api.endGesture()
    d = api.workspaces.value.find((w) => w.id === 'g-ws')!.dashboards[0]!
    expect(d.widgets.some((w) => w.id === 'wC')).toBe(true)
    const a = d.widgets.find((w) => w.id === 'wA')!
    expect(a.fx).toBeCloseTo(0.3)
    expect(a.fy).toBeCloseTo(0.4)
    expect(a.fw).toBeCloseTo(0.2)
  })

  it('a deletion in the parked blob beats the local drag of the same widget', () => {
    const api = useDashboards()
    const base = {
      schemaVersion: 1,
      workspaces: [{
        id: 'g2-ws',
        name: 'G2',
        dashboards: [{
          id: 'g2-d',
          name: 'S',
          widgets: [
            { id: 'del', fx: 0.1, fy: 0.1, fw: 0.2, fh: 0.2, title: 'Doomed' },
            { id: 'keep', fx: 0.5, fy: 0.5, fw: 0.2, fh: 0.2, title: 'Keep' }
          ]
        }],
        activeDashboardId: 'g2-d'
      }],
      activeWorkspaceId: 'g2-ws'
    }
    window.dispatchEvent(
      new StorageEvent('storage', { key: 'nexow:workspaces:v1', newValue: JSON.stringify(base) })
    )

    api.beginGesture()
    const doomed = api.workspaces.value.find((w) => w.id === 'g2-ws')!.dashboards[0]!.widgets.find((w) => w.id === 'del')!
    doomed.fx = 0.9

    const remote = JSON.parse(JSON.stringify(base)) as typeof base
    remote.workspaces[0]!.dashboards[0]!.widgets = remote.workspaces[0]!.dashboards[0]!.widgets.filter((w) => w.id !== 'del')
    window.dispatchEvent(
      new StorageEvent('storage', { key: 'nexow:workspaces:v1', newValue: JSON.stringify(remote) })
    )

    api.endGesture()
    const d = api.workspaces.value.find((w) => w.id === 'g2-ws')!.dashboards[0]!
    expect(d.widgets.some((w) => w.id === 'del')).toBe(false)
    expect(d.widgets.some((w) => w.id === 'keep')).toBe(true)
  })
})

describe('useDashboards — moving widgets between screens and workspaces', () => {
  beforeEach(() => localStorage.clear())

  /** Add one widget to `dashboardId` and hand back the created Widget. */
  function addOneWidget(api: ReturnType<typeof useDashboards>, dashboardId: string) {
    const d = api.workspaces.value.flatMap((w) => w.dashboards).find((x) => x.id === dashboardId)!
    const before = new Set(d.widgets.map((w) => w.id))
    api.addWidget(dashboardId)
    return d.widgets.find((w) => !before.has(w.id))!
  }

  it('moveWidgetToScreen re-parents the widget and reports the destination', () => {
    const api = useDashboards()
    api.setCanvasSize(1200, 800)
    const from = api.addDashboard()
    const to = api.addDashboard()
    api.renameDashboard(to.id, 'Charts')
    const w = addOneWidget(api, from.id)

    const landed = api.moveWidgetToScreen(w.id, to.id)

    expect(landed).toEqual({ screenName: 'Charts', workspaceName: api.activeWorkspace.value.name })
    expect(from.widgets.some((x) => x.id === w.id)).toBe(false)
    expect(to.widgets.some((x) => x.id === w.id)).toBe(true)
    // Same id + title: the entry is re-parented, not recreated, so the widget's
    // record (code/versions/state/thumbnail) travels with it untouched.
    expect(to.widgets.find((x) => x.id === w.id)?.title).toBe(w.title)
  })

  it('moveWidgetToScreen refuses a locked source, a locked target and the same screen', () => {
    const api = useDashboards()
    api.setCanvasSize(1200, 800)
    const from = api.addDashboard()
    const to = api.addDashboard()
    const w = addOneWidget(api, from.id)

    expect(api.moveWidgetToScreen(w.id, from.id)).toBeNull()

    api.toggleLock(to.id)
    expect(api.moveWidgetToScreen(w.id, to.id)).toBeNull()
    api.toggleLock(to.id)

    api.toggleLock(from.id)
    expect(api.moveWidgetToScreen(w.id, to.id)).toBeNull()
    api.toggleLock(from.id)

    // Still where it started after every refusal.
    expect(from.widgets.some((x) => x.id === w.id)).toBe(true)
  })

  it('moveWidgetToScreen drops the widget from the source screen phone stack order', () => {
    const api = useDashboards()
    api.setCanvasSize(1200, 800)
    const from = api.addDashboard()
    const to = api.addDashboard()
    const a = addOneWidget(api, from.id)
    const b = addOneWidget(api, from.id)
    from.mobileOrder = [b.id, a.id]

    api.moveWidgetToScreen(a.id, to.id)

    expect(from.mobileOrder).toEqual([b.id])
  })

  it('moveWidgetToWorkspace lands the widget on that workspace active screen', () => {
    const api = useDashboards()
    api.setCanvasSize(1200, 800)
    const other = api.addWorkspace()
    const otherScreen = other.dashboards[0]!
    // Back to the first workspace and place a widget there.
    api.setActiveWorkspace(api.workspaces.value[0]!.id)
    const home = api.addDashboard()
    const w = addOneWidget(api, home.id)

    const landed = api.moveWidgetToWorkspace(w.id, other.id)

    expect(landed?.workspaceName).toBe(other.name)
    expect(home.widgets.some((x) => x.id === w.id)).toBe(false)
    expect(otherScreen.widgets.some((x) => x.id === w.id)).toBe(true)
  })

  it('moveWidgetToWorkspace is a no-op for an unknown workspace', () => {
    const api = useDashboards()
    api.setCanvasSize(1200, 800)
    const home = api.addDashboard()
    const w = addOneWidget(api, home.id)

    expect(api.moveWidgetToWorkspace(w.id, 'nope')).toBeNull()
    expect(home.widgets.some((x) => x.id === w.id)).toBe(true)
  })
})

// The screen-tab and workspace-rail reorders use HTML5 drag-and-drop and reorder the
// list under the pointer, which can remove the node the browser would have fired
// `dragend` on — leaking _inGesture for the rest of the session. That used to mean
// remote adoption was refused forever; once gestures also hold the cloud push it
// would mean this device silently stops publishing its canvas. So it self-heals.
describe('useDashboards — stuck gesture self-heals', () => {
  const base = {
    schemaVersion: 1,
    workspaces: [{
      id: 'stuck-ws',
      name: 'Stuck',
      dashboards: [{ id: 'stuck-d', name: 'S', widgets: [{ id: 'w1', fx: 0.1, fy: 0.1, fw: 0.2, fh: 0.2, title: 'A' }] }],
      activeDashboardId: 'stuck-d'
    }],
    activeWorkspaceId: 'stuck-ws'
  }

  function push(blob: unknown) {
    window.dispatchEvent(
      new StorageEvent('storage', { key: 'nexow:workspaces:v1', newValue: JSON.stringify(blob) })
    )
  }

  it('a gesture that never ends stops blocking adoption after the stale window', () => {
    const api = useDashboards()
    push(base)
    expect(api.workspaces.value.some((w) => w.id === 'stuck-ws')).toBe(true)

    // A drag whose `dragend` never arrives.
    api.beginGesture()

    const remote = JSON.parse(JSON.stringify(base)) as typeof base
    remote.workspaces[0]!.dashboards[0]!.widgets.push({ id: 'w2', fx: 0.6, fy: 0.6, fw: 0.2, fh: 0.2, title: 'B' })
    push(remote)
    // Correctly parked while the gesture looks live.
    expect(api.workspaces.value.find((w) => w.id === 'stuck-ws')!.dashboards[0]!.widgets.some((w) => w.id === 'w2')).toBe(false)

    // 30s later the gesture is stuck, not slow: it settles itself, the parked blob
    // lands, and the canvas is converged again.
    vi.useFakeTimers()
    vi.setSystemTime(Date.now() + 31_000)
    try {
      expect(api.isGesturing()).toBe(false)
      const widgets = api.workspaces.value.find((w) => w.id === 'stuck-ws')!.dashboards[0]!.widgets
      expect(widgets.some((w) => w.id === 'w2')).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })
})

// The widget-eating bug. On a second device the two halves of a new widget arrive over
// DIFFERENT channels: the docs (chat + versions) over the user_docs feed, the layout
// blob that places them over workspace_layouts. Orphan recovery archives and then
// DELETES every record whose id the layout doesn't mention — so a sweep in that window
// tombstones the widget another device just built, and the tombstones replicate back.
describe('useDashboards — orphan recovery refuses to run on a stale layout', () => {
  it('does nothing while the cloud cache is not fully hydrated', async () => {
    const { setStorageMode } = await import('~/sync/mode')
    const { __resetReplicator } = await import('~/sync/replicator')

    __resetReplicator() // cloudHydrated() === false
    setStorageMode('cloud')
    try {
      // Bails before ever asking the library which records exist — so nothing can be
      // judged unplaced, and nothing is archived or tombstoned.
      expect(await useDashboards().recoverOrphanWidgets()).toBe(0)
    } finally {
      setStorageMode('local')
    }
  })

  // In LOCAL (privacy) mode there is no second device and no split-channel window, so
  // the sweep must still work — the guard is about cloud staleness, not a kill switch.
  it('still runs in local mode, where the layout is the only copy', async () => {
    const api = useDashboards()
    // The mocked widgets/db has no getAllWidgetIds, so recoverOrphans returns 0 — the
    // point here is that it got PAST the cloud guard and reached the library sweep
    // rather than short-circuiting on hydration state.
    await expect(api.recoverOrphanWidgets()).resolves.toBe(0)
  })
})

// Whiteboard annotation layer: elements are NOT widgets — they live in the
// screen's boardElements array, overlap freely and never touch widget records.
describe('useDashboards — board elements', () => {
  it('removing a box removes the connectors bound to it, in one undo step', async () => {
    const { addDashboard, addBoardElement, removeBoardElement, applyBoardPlan, setCanvasSize, undo } = useDashboards()
    setCanvasSize(1000, 800)
    const d = addDashboard()
    const a = addBoardElement({ kind: 'rect' }, d.id)!
    const b = addBoardElement({ kind: 'rect' }, d.id)!
    applyBoardPlan({
      adds: [{ element: { kind: 'arrow', fx: 0, fy: 0, fw: 0.1, fh: 0.1, from: { id: a }, to: { id: b } } }],
      updates: [],
      removes: []
    }, d.id)
    expect(d.boardElements).toHaveLength(3)
    removeBoardElement(d.id, a)
    expect(d.boardElements!.map((e) => e.id)).toEqual([b])
    await undo()
    const after = useDashboards().dashboards.value.find((x) => x.id === d.id)!
    expect(after.boardElements).toHaveLength(3)
  })

  it('applyBoardPlan binds connectors to boxes added in the same batch by ref', () => {
    const { addDashboard, applyBoardPlan, setCanvasSize } = useDashboards()
    setCanvasSize(1000, 800)
    const d = addDashboard()
    const out = applyBoardPlan({
      adds: [
        // The connector comes FIRST: its target ids are minted before anything lands.
        { element: { kind: 'arrow', fx: 0, fy: 0, fw: 0.1, fh: 0.1, from: { id: 'ref:x', side: 'r' }, to: { id: 'ref:y' } } },
        { ref: 'x', element: { kind: 'rect', fx: 0.1, fy: 0.1, fw: 0.1, fh: 0.1 } },
        { ref: 'y', element: { kind: 'rect', fx: 0.5, fy: 0.1, fw: 0.1, fh: 0.1 } }
      ],
      updates: [],
      removes: []
    }, d.id)!
    const arrow = d.boardElements![0]!
    expect(arrow.from).toEqual({ id: out.ids[1], side: 'r' })
    expect(arrow.to).toEqual({ id: out.ids[2] })
  })

  it('addBoardElement drops an element centred on the given point', () => {
    const { addDashboard, addBoardElement, setCanvasSize } = useDashboards()
    setCanvasSize(1000, 800)
    const d = addDashboard()
    const recordCallsBefore = vi.mocked(createWidgetRecord).mock.calls.length
    const id = addBoardElement({ kind: 'rect', at: { x: 500, y: 400 } }, d.id)
    expect(id).toBeTruthy()
    const el = d.boardElements![0]!
    expect(el.id).toBe(id)
    expect(el.kind).toBe('rect')
    // Centred: fx + fw/2 = 0.5 of the canvas.
    expect(el.fx + el.fw / 2).toBeCloseTo(0.5)
    expect(el.fy + el.fh / 2).toBeCloseTo(0.5)
    // No widget record was created — it is not a widget.
    expect(d.widgets.length).toBe(0)
    expect(vi.mocked(createWidgetRecord).mock.calls.length).toBe(recordCallsBefore)
  })

  it('updateBoardElement patches styles and refuses on a locked element (except unlock)', () => {
    const { addDashboard, addBoardElement, updateBoardElement, setCanvasSize } = useDashboards()
    setCanvasSize(1000, 800)
    const d = addDashboard()
    const id = addBoardElement({ kind: 'text' }, d.id)!
    updateBoardElement(d.id, id, { content: 'hello', above: true })
    const el = d.boardElements![0]!
    expect(el.content).toBe('hello')
    expect(el.above).toBe(true)
    updateBoardElement(d.id, id, { locked: true })
    // Locked: a style patch is refused…
    updateBoardElement(d.id, id, { content: 'ignored' })
    expect(el.content).toBe('hello')
    // …but unlocking still goes through.
    updateBoardElement(d.id, id, { locked: false })
    expect(el.locked).toBe(false)
  })

  it('removeBoardElement deletes the element and respects screen/element locks', () => {
    const { addDashboard, addBoardElement, removeBoardElement, updateBoardElement, toggleLock, setCanvasSize } = useDashboards()
    setCanvasSize(1000, 800)
    const d = addDashboard()
    const a = addBoardElement({ kind: 'note' }, d.id)!
    const b = addBoardElement({ kind: 'arrow' }, d.id)!
    updateBoardElement(d.id, b, { locked: true })
    removeBoardElement(d.id, b)
    expect(d.boardElements!.map((e) => e.id)).toEqual([a, b])
    toggleLock(d.id)
    removeBoardElement(d.id, a)
    expect(d.boardElements!.length).toBe(2)
    toggleLock(d.id)
    removeBoardElement(d.id, a)
    expect(d.boardElements!.map((e) => e.id)).toEqual([b])
  })

  it('addBoardElement refuses on a locked screen', () => {
    const { addDashboard, addBoardElement, toggleLock, setCanvasSize } = useDashboards()
    setCanvasSize(1000, 800)
    const d = addDashboard()
    toggleLock(d.id)
    expect(addBoardElement({ kind: 'line' }, d.id)).toBeNull()
    expect(d.boardElements ?? []).toEqual([])
  })

  it('addBoardElement stores a media src for image/video kinds', () => {
    const { addDashboard, addBoardElement, setCanvasSize } = useDashboards()
    setCanvasSize(1000, 800)
    const d = addDashboard()
    const id = addBoardElement({ kind: 'image', src: 'https://cdn.example/pic.png' }, d.id)
    expect(id).toBeTruthy()
    expect(d.boardElements![0]).toMatchObject({
      id,
      kind: 'image',
      src: 'https://cdn.example/pic.png'
    })
  })
})


// A reload of the SAME tab already worked via sessionStorage (WINDOW_VIEW_KEY); the gap
// was a brand-new tab/window or a PWA relaunch, which starts with an empty sessionStorage
// and used to always land on the first workspace/screen. loadWindowView is a pure
// function, so these test it directly rather than fighting the module-singleton `view`
// useState (already initialized by earlier tests in this file).
describe('loadWindowView — device-durable last-active fallback', () => {
  beforeEach(() => {
    sessionStorage.clear()
    localStorage.clear()
  })

  it('falls back to the last-active workspace/screen from localStorage when this window has no session view', () => {
    localStorage.setItem('nexow-active-workspace', 'ws-2')
    localStorage.setItem('nexow-active-screen', JSON.stringify({ 'ws-2': 'screen-5' }))
    expect(loadWindowView()).toEqual({ activeWorkspaceId: 'ws-2', activeScreen: { 'ws-2': 'screen-5' } })
  })

  it('prefers this window\'s own sessionStorage view over the durable fallback', () => {
    localStorage.setItem('nexow-active-workspace', 'ws-2')
    sessionStorage.setItem('nexow-window-view', JSON.stringify({ activeWorkspaceId: 'ws-1', activeScreen: {} }))
    expect(loadWindowView().activeWorkspaceId).toBe('ws-1')
  })

  it('defaults to a fresh view when neither session nor durable storage has anything', () => {
    expect(loadWindowView()).toEqual({ activeWorkspaceId: null, activeScreen: {} })
  })

  it('ignores a corrupt durable screen map instead of throwing', () => {
    localStorage.setItem('nexow-active-workspace', 'ws-2')
    localStorage.setItem('nexow-active-screen', '{not json')
    expect(loadWindowView()).toEqual({ activeWorkspaceId: null, activeScreen: {} })
  })
})

describe('addSiteWidget', () => {
  // Geometry is assigned directly rather than through updateWidget, which
  // cascade-resizes neighbours and would move the very rects these cases assert on.
  const place = (d: { widgets: { id: string }[] }, id: string, g: object) =>
    Object.assign(d.widgets.find((w) => w.id === id)!, g)

  beforeEach(() => {
    localStorage.clear()
    vi.mocked(createWidgetRecord).mockClear()
  })

  it('creates ONE widget with ONE version and one undo step', async () => {
    const { dashboards, addDashboard, addSiteWidget, setCanvasSize, undo } = useDashboards()
    setCanvasSize(1000, 800)
    const d = addDashboard()
    const id = await addSiteWidget({ url: 'https://example.com/' }, d.id)

    expect(id).toBeTruthy()
    expect(d.widgets).toHaveLength(1)
    expect(d.widgets[0]!.title).toBe('example.com')
    expect(createWidgetRecord).toHaveBeenCalledTimes(1)
    expect(vi.mocked(createWidgetRecord).mock.calls[0]![1]).toHaveLength(1)

    // ONE press. Composing addWidget + applyStarterCode snapshots twice, so this
    // is the regression guard for that. undo() swaps the whole workspace tree, so
    // re-read the screen rather than trusting the old reference.
    await undo()
    expect(dashboards.value.find((x) => x.id === d.id)!.widgets).toHaveLength(0)
  })

  it('writes the embed starter so Edit shows the URL field, not the AI builder', async () => {
    const { readEmbedWidget } = await import('~/utils/dashboard/embedWidget')
    const { addDashboard, addSiteWidget, setCanvasSize } = useDashboards()
    setCanvasSize(1000, 800)
    const d = addDashboard()
    await addSiteWidget({ url: 'https://example.com/' }, d.id)
    const code = (vi.mocked(createWidgetRecord).mock.calls[0]![1] as { code: string }[])[0]!.code
    expect(readEmbedWidget(code)).toEqual({ url: 'https://example.com/', title: 'example.com' })
    // Every launched site is a real embed, including one that turns out to refuse
    // framing: only ctx.embed.web reaches the server preview and the remote
    // browser, which are the rungs that exist for exactly those pages.
    expect(code).toContain('ctx.embed.web')
  })

  it('places the new widget beside the widget the link came from', async () => {
    const { addDashboard, addWidget, addSiteWidget, setCanvasSize } = useDashboards()
    setCanvasSize(1000, 800)
    const d = addDashboard()
    const src = addWidget(d.id)!
    place(d, src, { fx: 0.05, fy: 0.1, fw: 0.3, fh: 0.5 })
    const id = await addSiteWidget({ url: 'https://example.com/', near: src }, d.id)
    const child = d.widgets.find((w) => w.id === id)!
    // Immediately to the right, top-aligned — not wherever the raster scan lands.
    expect(child.fx).toBeGreaterThanOrEqual(0.35)
    expect(child.fx).toBeLessThan(0.4)
    expect(child.fy).toBeCloseTo(0.1, 2)
  })

  it('opens the site at a phone shape', async () => {
    const { addDashboard, addWidget, addSiteWidget, setCanvasSize } = useDashboards()
    setCanvasSize(1000, 800)
    const d = addDashboard()
    const src = addWidget(d.id)!
    place(d, src, { fx: 0.05, fy: 0.1, fw: 0.3, fh: 0.5 })
    const id = await addSiteWidget({ url: 'https://example.com/', near: src }, d.id)
    const child = d.widgets.find((w) => w.id === id)!
    // The store's choice of preset is the product decision here: a site opens as
    // a handset, so the page renders the mobile layout that fits the box.
    expect((child.fw * 1000) / (child.fh * 800)).toBeCloseTo(presetAspect('phone')!, 2)
  })

  it('anchors to the GROUP rect when the source is a group member', async () => {
    const { addDashboard, addWidget, addSiteWidget, setCanvasSize } = useDashboards()
    setCanvasSize(1000, 800)
    const d = addDashboard()
    const src = addWidget(d.id)!
    const group = { id: 'g1', title: 'G', fx: 0.5, fy: 0.1, fw: 0.3, fh: 0.4, layout: 'tabs' as const, memberIds: [src] }
    d.groups = [group]
    // A member's fractions are relative to the GROUP's content area, so reading
    // them as canvas coords would place the child somewhere unrelated.
    place(d, src, { groupId: 'g1', fx: 0, fy: 0, fw: 1, fh: 1 })
    const id = await addSiteWidget({ url: 'https://example.com/', near: src }, d.id)
    const child = d.widgets.find((x) => x.id === id)!

    expect(child.groupId).toBeUndefined()
    // Touching the group on one side, overlapping neither it nor anything else.
    const gap = 0.02
    const touches = Math.abs(child.fx + child.fw - group.fx) < gap
      || Math.abs(child.fx - (group.fx + group.fw)) < gap
      || Math.abs(child.fy + child.fh - group.fy) < gap
      || Math.abs(child.fy - (group.fy + group.fh)) < gap
    expect(touches).toBe(true)
    const overlaps = child.fx < group.fx + group.fw && child.fx + child.fw > group.fx
      && child.fy < group.fy + group.fh && child.fy + child.fh > group.fy
    expect(overlaps).toBe(false)
  })

  it('refuses on a locked dashboard, creating nothing', async () => {
    const { addDashboard, addSiteWidget, setCanvasSize } = useDashboards()
    setCanvasSize(1000, 800)
    const d = addDashboard()
    d.locked = true
    expect(await addSiteWidget({ url: 'https://example.com/' }, d.id)).toBeNull()
    expect(d.widgets).toHaveLength(0)
    expect(createWidgetRecord).not.toHaveBeenCalled()
  })

  // A full canvas used to be a refusal (and a "no room" toast). It isn't: the
  // click is the user's, so the site lands and the layout absorbs it — how depends
  // entirely on whether the screen has anywhere to grow.
  it('halves the largest widget when the canvas is full and cannot scroll', async () => {
    const { dashboards, addDashboard, addWidget, addSiteWidget, setCanvasSize, undo } = useDashboards()
    setCanvasSize(1000, 800)
    const d = addDashboard()
    d.allowXScroll = false
    d.allowYScroll = false
    const big = addWidget(d.id)!
    place(d, big, { fx: 0, fy: 0, fw: 1, fh: 1 })
    const id = await addSiteWidget({ url: 'https://example.com/' }, d.id)
    expect(id).toBeTruthy()
    expect(d.widgets).toHaveLength(2)
    expect(d.widgets.find((w) => w.id === big)!.fw).toBeLessThan(1)

    // Snapshot is taken BEFORE the split, so one undo restores the neighbor
    // as well as removing the site — not a permanently half-sized leftover.
    await undo()
    const restored = dashboards.value.find((x) => x.id === d.id)!
    expect(restored.widgets).toHaveLength(1)
    expect(restored.widgets.find((w) => w.id === big)!.fw).toBe(1)
    expect(restored.widgets.find((w) => w.id === big)!.fh).toBe(1)
  })

  it('grows the scroll axis instead, leaving the hand-placed widget whole', async () => {
    const { addDashboard, addWidget, addSiteWidget, setCanvasSize } = useDashboards()
    setCanvasSize(1000, 800)
    const d = addDashboard()
    d.allowXScroll = false
    d.allowYScroll = true
    const big = addWidget(d.id)!
    place(d, big, { fx: 0, fy: 0, fw: 1, fh: 1 })
    const id = await addSiteWidget({ url: 'https://example.com/' }, d.id)
    const child = d.widgets.find((w) => w.id === id)!
    expect(d.widgets.find((w) => w.id === big)!.fw).toBe(1)
    // Past the fold: the content layer is sized from these extents, so the canvas
    // is now taller than the viewport and the launcher scrolls the box into view.
    expect(child.fy).toBeGreaterThanOrEqual(1)
  })

  it('slots into mobileOrder right after its source instead of the bottom', async () => {
    const { addDashboard, addWidget, addSiteWidget, setCanvasSize } = useDashboards()
    setCanvasSize(1000, 800)
    const d = addDashboard()
    const a = addWidget(d.id)!
    place(d, a, { fx: 0, fy: 0, fw: 0.25, fh: 0.4 })
    const b = addWidget(d.id)!
    place(d, b, { fx: 0, fy: 0.5, fw: 0.25, fh: 0.4 })
    d.mobileOrder = [a, b]
    const id = await addSiteWidget({ url: 'https://example.com/', near: a }, d.id)
    expect(id).toBeTruthy()
    // Without this the phone stack sends it to the very bottom, far below the tap.
    expect(d.mobileOrder).toEqual([a, id, b])
  })

  it('does not mark the box as arriving — the flyer reveals it instead', async () => {
    const { addDashboard, addSiteWidget, setCanvasSize } = useDashboards()
    const { isArriving } = useLayoutChoreography()
    setCanvasSize(1000, 800)
    const d = addDashboard()
    const id = await addSiteWidget({ url: 'https://example.com/' }, d.id)
    expect(isArriving(id!)).toBe(false)
  })
})
