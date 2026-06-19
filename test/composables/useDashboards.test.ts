import { describe, it, expect, beforeEach, vi } from 'vitest'

// Stub the persistence layer so removeWidget/clearWidgets' archiveWidget never
// touches IndexedDB and so we can keep the state mutations deterministic.
vi.mock('~/utils/widgetDb', () => ({
  getWidgetRecord: vi.fn(async () => null),
  deleteWidgetRecord: vi.fn(async () => {}),
  saveToLibrary: vi.fn(async () => {}),
  getLibrary: vi.fn(async () => []),
  renameLibraryEntry: vi.fn(async () => {}),
  deleteLibraryEntry: vi.fn(async () => {}),
  createWidgetRecord: vi.fn(async () => {})
}))

import { useDashboards } from '~/composables/useDashboards'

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

  it('addWidget pushes a widget with fractional geometry into the active screen', () => {
    const { addDashboard, addWidget, activeDashboard, setCanvasSize } = useDashboards()
    setCanvasSize(1000, 800)
    const d = addDashboard()
    expect(activeDashboard.value.id).toBe(d.id)
    const ok = addWidget()
    expect(ok).toBe(true)
    expect(d.widgets.length).toBe(1)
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

  it('removeWidget removes the widget from the screen', () => {
    const { addDashboard, addWidget, setCanvasSize, removeWidget } = useDashboards()
    setCanvasSize(1000, 800)
    const d = addDashboard()
    addWidget()
    const w = d.widgets[0]!
    expect(d.widgets.length).toBe(1)
    removeWidget(d.id, w.id)
    expect(d.widgets.length).toBe(0)
  })

  it('toggleLock flips the dashboard lock and blocks mutations while locked', () => {
    const { addDashboard, addWidget, setCanvasSize, toggleLock, clearWidgets } = useDashboards()
    setCanvasSize(1000, 800)
    const d = addDashboard()
    addWidget()
    expect(!!d.locked).toBe(false)

    toggleLock(d.id)
    expect(d.locked).toBe(true)
    // Locked: addWidget refuses and clearWidgets is a no-op.
    expect(addWidget(d.id)).toBe(false)
    clearWidgets(d.id)
    expect(d.widgets.length).toBe(1)

    toggleLock(d.id)
    expect(d.locked).toBe(false)
  })

  it('clearWidgets empties an unlocked screen', () => {
    const { addDashboard, addWidget, setCanvasSize, clearWidgets } = useDashboards()
    setCanvasSize(1000, 800)
    const d = addDashboard()
    addWidget()
    addWidget()
    expect(d.widgets.length).toBe(2)
    clearWidgets(d.id)
    expect(d.widgets.length).toBe(0)
  })
})
