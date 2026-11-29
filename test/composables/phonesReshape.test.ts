// The store actions the Phone element adds to useDashboards: reshaping a box to a
// handset and removing a widget WITHOUT archiving it. Same persistence stub as
// useDashboards.test.ts.

import { describe, it, expect, beforeEach, vi } from 'vitest'

vi.mock('~/widgets/db', () => ({
  getWidgetRecord: vi.fn(async () => null),
  deleteWidgetRecord: vi.fn(async () => {}),
  saveToLibrary: vi.fn(async () => {}),
  getLibrary: vi.fn(async () => []),
  renameLibraryEntry: vi.fn(async () => {}),
  deleteLibraryEntry: vi.fn(async () => {}),
  createWidgetRecord: vi.fn(async () => {}),
  snapshotWidgetForRecycle: vi.fn(async () => null),
  restoreWidgetFromRecycle: vi.fn(async () => {})
}))

import { useDashboards } from '~/composables/widgets/useDashboards'
import { deleteWidgetRecord } from '~/widgets/db'
import { MIN_PX, PHONE_REAL_PX, presetAspect } from '~/utils/dashboard/layout'

// The handset BODY's aspect (bezel, status line and chin around a 9:20 screen).
const ASPECT = presetAspect('phone')!
// The header floats over a phone, so the box is the handset alone.
const CHROME = 0
const CANVAS = { w: 1200, h: 800 }

function px(w: { fw: number; fh: number; fx: number; fy: number }) {
  return { w: w.fw * CANVAS.w, h: w.fh * CANVAS.h, x: w.fx * CANVAS.w, y: w.fy * CANVAS.h }
}

describe('reshapeWidgetToPreset', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.mocked(deleteWidgetRecord).mockClear()
  })

  function freshBox(canvas = CANVAS) {
    const { addDashboard, addWidget, setCanvasSize } = useDashboards()
    const d = addDashboard()
    setCanvasSize(canvas.w, canvas.h)
    const id = addWidget(d.id)!
    return { d, id, w: d.widgets.find((x) => x.id === id)! }
  }

  it('makes a big hero box a life-size handset, keeping its top-left', () => {
    const { reshapeWidgetToPreset } = useDashboards()
    const { d, id, w } = freshBox()
    const before = px(w)
    expect(reshapeWidgetToPreset(d.id, id, 'phone')).toBe(true)
    const after = px(w)
    expect(Math.round(after.x)).toBe(Math.round(before.x))
    expect(Math.round(after.y)).toBe(Math.round(before.y))
    expect(Math.round(after.w)).toBe(PHONE_REAL_PX.w)
    expect(Math.round(after.h)).toBe(PHONE_REAL_PX.h + CHROME)
    expect(after.w / (after.h - CHROME)).toBeCloseTo(ASPECT, 2)
  })

  it('grows a tiny box to life size too — a phone is meant to look like one', () => {
    const { reshapeWidgetToPreset, updateWidget } = useDashboards()
    const { d, id, w } = freshBox()
    updateWidget(d.id, id, { fw: 50 / CANVAS.w, fh: 60 / CANVAS.h })
    reshapeWidgetToPreset(d.id, id, 'phone')
    const after = px(w)
    expect(Math.round(after.w)).toBe(PHONE_REAL_PX.w)
    expect(Math.round(after.h)).toBe(PHONE_REAL_PX.h + CHROME)
  })

  it('is idempotent', () => {
    const { reshapeWidgetToPreset } = useDashboards()
    const { d, id, w } = freshBox()
    reshapeWidgetToPreset(d.id, id, 'phone')
    const once = { ...w }
    reshapeWidgetToPreset(d.id, id, 'phone')
    expect(w.fx).toBeCloseTo(once.fx, 6)
    expect(w.fy).toBeCloseTo(once.fy, 6)
    expect(w.fw).toBeCloseTo(once.fw, 6)
    expect(w.fh).toBeCloseTo(once.fh, 6)
  })

  it('shrinks to the canvas on a short screen and slides up to stay on it', () => {
    const SHORT = { w: 1200, h: 400 }
    const { reshapeWidgetToPreset } = useDashboards()
    const { d, id, w } = freshBox(SHORT)
    reshapeWidgetToPreset(d.id, id, 'phone')
    const after = { w: w.fw * SHORT.w, h: w.fh * SHORT.h, y: w.fy * SHORT.h }
    expect(Math.round(after.h)).toBe(SHORT.h)
    expect(after.y).toBeCloseTo(0, 6)
    expect(after.w / (after.h - CHROME)).toBeCloseTo(ASPECT, 2)
  })

  it('shoves a neighbour it now overlaps aside and stays put itself', () => {
    const { reshapeWidgetToPreset, updateWidget, addWidget } = useDashboards()
    const { d, id, w } = freshBox()
    // A small phone box with a neighbour right below it. Both widgets exist before
    // either is placed: adding one can split the other in place.
    const nId = addWidget(d.id)!
    updateWidget(d.id, id, { fx: 100 / CANVAS.w, fy: 20 / CANVAS.h, fw: 200 / CANVAS.w, fh: 200 / CANVAS.h })
    updateWidget(d.id, nId, { fx: 100 / CANVAS.w, fy: 240 / CANVAS.h, fw: 300 / CANVAS.w, fh: 200 / CANVAS.h })
    reshapeWidgetToPreset(d.id, id, 'phone')
    const phone = px(w)
    const neighbour = px(d.widgets.find((x) => x.id === nId)!)
    expect(Math.round(phone.x)).toBe(100)
    expect(Math.round(phone.y)).toBe(20)
    const overlapX = Math.min(phone.x + phone.w, neighbour.x + neighbour.w) - Math.max(phone.x, neighbour.x)
    const overlapY = Math.min(phone.y + phone.h, neighbour.y + neighbour.h) - Math.max(phone.y, neighbour.y)
    // At most the 1px border merge.
    expect(Math.min(overlapX, overlapY)).toBeLessThanOrEqual(1.5)
  })

  it("'box' fit keeps the dragged size: the handset inside it, top-left fixed", () => {
    const { reshapeWidgetToPreset, updateWidget } = useDashboards()
    const { d, id, w } = freshBox()
    updateWidget(d.id, id, { fx: 100 / CANVAS.w, fy: 100 / CANVAS.h, fw: 400 / CANVAS.w, fh: 400 / CANVAS.h })
    reshapeWidgetToPreset(d.id, id, 'phone', { fit: 'box' })
    const after = px(w)
    expect(Math.round(after.x)).toBe(100)
    expect(Math.round(after.y)).toBe(100)
    expect(Math.round(after.h)).toBe(400)
    expect(Math.round(after.w)).toBe(Math.round((400 - CHROME) * ASPECT))
  })

  it("'box' fit never drops below the minimum width", () => {
    const { reshapeWidgetToPreset, updateWidget } = useDashboards()
    const { d, id, w } = freshBox()
    updateWidget(d.id, id, { fw: 50 / CANVAS.w, fh: 60 / CANVAS.h })
    reshapeWidgetToPreset(d.id, id, 'phone', { fit: 'box' })
    const after = px(w)
    expect(Math.round(after.w)).toBe(MIN_PX.w)
    expect(Math.round(after.h)).toBe(Math.round(MIN_PX.w / ASPECT) + CHROME)
  })

  it('refuses a locked screen', () => {
    const { reshapeWidgetToPreset } = useDashboards()
    const { d, id } = freshBox()
    d.locked = true
    expect(reshapeWidgetToPreset(d.id, id, 'phone')).toBe(false)
    d.locked = false
  })
})

describe('removeWidget({ archive: false })', () => {
  it('deletes the record instead of archiving it', async () => {
    const { addDashboard, addWidget, setCanvasSize, removeWidget, dashboardIdOf } = useDashboards()
    const d = addDashboard()
    setCanvasSize(CANVAS.w, CANVAS.h)
    const id = addWidget(d.id)!
    expect(dashboardIdOf(id)).toBe(d.id)
    await removeWidget(d.id, id, { archive: false })
    expect(d.widgets.some((x) => x.id === id)).toBe(false)
    expect(dashboardIdOf(id)).toBeNull()
    // Asynchronous: it first checks whether an installed app still points at this record.
    await vi.waitFor(() => expect(deleteWidgetRecord).toHaveBeenCalledWith(id))
  })
})
