import {
  getWidgetRecord,
  createWidgetRecord,
  type LibraryEntry,
  type WidgetVersion
} from '~/utils/widgetDb'
import {
  cascadeResize,
  dropGeometry,
  nextSlotGeometry,
  type PxRect
} from '~/utils/layout'
import { useWidgetLibrary } from '~/composables/useWidgetLibrary'

export interface Widget {
  id: string
  // Geometry stored as fractions of the canvas (0..1) so the layout scales
  // proportionally with the screen and never overflows.
  fx: number
  fy: number
  fw: number
  fh: number
  title: string
  // Per-widget read-only lock (independent of the dashboard-wide lock): blocks
  // dragging and resizing of just this widget.
  locked?: boolean
  // Hide the title/drag header to reclaim the space for the widget content.
  headerHidden?: boolean
}

export interface Dashboard {
  id: string
  name: string
  widgets: Widget[]
  // When locked, the dashboard is read-only: no drag, resize, add or remove.
  locked?: boolean
}

const STORAGE_KEY = 'nexow:dashboards:v2'

// Ensures the localStorage persistence watcher is registered only once,
// no matter how many components call useDashboards().
let persistenceBound = false

// Snapshot of a widget layout taken when a resize gesture starts, so every
// frame's cascade is computed against the gesture's origin (no drift).
let resizeSnapshot: { dashboardId: string; widgetId: string; widgets: Widget[] } | null = null

// ---- Undo / redo (client-only, module-level) ----
const _undoStack: string[] = []
const _redoStack: string[] = []
let _inGesture = false
let _gestureSnap: string | null = null
const _MAX_UNDO = 50

function uid(): string {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID()
  return Math.random().toString(36).slice(2, 11)
}

/** The placeholder name a freshly-added widget gets (e.g. "Widget 3"). */
function defaultWidgetTitle(index: number): string {
  return `Widget ${index}`
}

/**
 * True when a title is still the auto-assigned "Widget N" placeholder — i.e. the
 * user hasn't named it. Used to decide whether to auto-name on the first prompt.
 */
export function isDefaultWidgetTitle(title: string): boolean {
  return /^Widget \d+$/.test(title.trim())
}

function createDashboard(name: string): Dashboard {
  return { id: uid(), name, widgets: [] }
}

interface PersistedState {
  dashboards: Dashboard[]
  activeId: string
}

function load(): PersistedState {
  if (import.meta.client) {
    try {
      const raw = localStorage.getItem(STORAGE_KEY)
      if (raw) {
        const parsed = JSON.parse(raw) as PersistedState
        if (parsed?.dashboards?.length) return parsed
      }
    } catch {
      // ignore corrupt storage, fall back to default
    }
  }
  const first = createDashboard('Screen 1')
  return { dashboards: [first], activeId: first.id }
}

export function useDashboards() {
  const dashboards = useState<Dashboard[]>('nexow-dashboards', () => load().dashboards)
  const activeId = useState<string>('nexow-active-id', () => load().activeId)
  // Live pixel size of the visible canvas, reported by DashboardCanvas.
  const canvasSize = useState('nexow-canvas-size', () => ({ w: 0, h: 0 }))

  // ---- Undo / redo ----
  const undoLen = useState('nexow-undo-len', () => 0)
  const redoLen = useState('nexow-redo-len', () => 0)
  const canUndo = computed(() => undoLen.value > 0)
  const canRedo = computed(() => redoLen.value > 0)

  function _snap(): string {
    return JSON.stringify({ dashboards: dashboards.value, activeId: activeId.value })
  }

  function _pushUndo(serialized: string) {
    _undoStack.push(serialized)
    if (_undoStack.length > _MAX_UNDO) _undoStack.shift()
    _redoStack.length = 0
    undoLen.value = _undoStack.length
    redoLen.value = 0
  }

  function snapshot() {
    if (_inGesture) return
    _pushUndo(_snap())
  }

  function beginGesture() {
    if (!_inGesture) {
      _gestureSnap = _snap()
      _inGesture = true
    }
  }

  function endGesture() {
    if (_inGesture && _gestureSnap) {
      _pushUndo(_gestureSnap)
      _gestureSnap = null
    }
    _inGesture = false
  }

  function undo(): boolean {
    if (!_undoStack.length) return false
    _redoStack.push(_snap())
    const prev = JSON.parse(_undoStack.pop()!) as PersistedState
    dashboards.value = prev.dashboards
    activeId.value = prev.activeId
    undoLen.value = _undoStack.length
    redoLen.value = _redoStack.length
    return true
  }

  function redo(): boolean {
    if (!_redoStack.length) return false
    _undoStack.push(_snap())
    const next = JSON.parse(_redoStack.pop()!) as PersistedState
    dashboards.value = next.dashboards
    activeId.value = next.activeId
    undoLen.value = _undoStack.length
    redoLen.value = _redoStack.length
    return true
  }

  // Persist on any change (client only), registered a single time.
  if (import.meta.client && !persistenceBound) {
    persistenceBound = true
    watch(
      [dashboards, activeId],
      () => {
        try {
          localStorage.setItem(
            STORAGE_KEY,
            JSON.stringify({ dashboards: dashboards.value, activeId: activeId.value })
          )
        } catch {
          // storage full / unavailable — silently ignore
        }
      },
      { deep: true }
    )
  }

  const activeIndex = computed(() =>
    Math.max(0, dashboards.value.findIndex((d) => d.id === activeId.value))
  )

  const activeDashboard = computed(() => dashboards.value[activeIndex.value])

  function setCanvasSize(w: number, h: number) {
    if (w > 0 && h > 0 && (w !== canvasSize.value.w || h !== canvasSize.value.h)) {
      canvasSize.value = { w, h }
    }
  }

  function bounds() {
    if (canvasSize.value.w && canvasSize.value.h) return canvasSize.value
    if (import.meta.client) return { w: window.innerWidth, h: window.innerHeight - 40 }
    return { w: 1280, h: 720 }
  }

  function getDashboard(id?: string) {
    return id ? dashboards.value.find((d) => d.id === id) : activeDashboard.value
  }

  function setActive(id: string) {
    activeId.value = id
  }

  function goTo(index: number) {
    const d = dashboards.value[index]
    if (d) activeId.value = d.id
  }

  function addDashboard() {
    snapshot()
    const d = createDashboard(`Screen ${dashboards.value.length + 1}`)
    dashboards.value.push(d)
    activeId.value = d.id
    return d
  }

  function removeDashboard(id: string) {
    if (dashboards.value.length <= 1) return
    const idx = dashboards.value.findIndex((d) => d.id === id)
    if (idx === -1) return
    snapshot()
    dashboards.value.splice(idx, 1)
    if (activeId.value === id) {
      const next = dashboards.value[Math.max(0, idx - 1)]
      if (next) activeId.value = next.id
    }
  }

  function renameDashboard(id: string, name: string) {
    const d = dashboards.value.find((d) => d.id === id)
    if (!d) return
    const trimmed = name.trim() || d.name
    if (trimmed === d.name) return
    snapshot()
    d.name = trimmed
  }

  /** Reorder screens by moving `fromId` to the slot currently held by `toId`. */
  function moveDashboard(fromId: string, toId: string) {
    if (fromId === toId) return
    const from = dashboards.value.findIndex((d) => d.id === fromId)
    const to = dashboards.value.findIndex((d) => d.id === toId)
    if (from === -1 || to === -1) return
    const [moved] = dashboards.value.splice(from, 1)
    if (moved) dashboards.value.splice(to, 0, moved)
  }

  /**
   * Add a widget. Prefers an empty slot; if the board is full, it makes room by
   * splitting the largest widget in half — so adding never fails.
   */
  function addWidget(dashboardId?: string): boolean {
    const d = getDashboard(dashboardId)
    if (!d || d.locked) return false
    snapshot()
    const title = defaultWidgetTitle(d.widgets.length + 1)
    d.widgets.push({ id: uid(), title, ...nextSlotGeometry(d.widgets, bounds()) })
    return true
  }

  // The saved-widget library is its own store; the dashboard store only needs
  // archiveWidget (to archive widgets on close/clear).
  const { archiveWidget } = useWidgetLibrary()

  function removeWidget(dashboardId: string, widgetId: string) {
    const d = getDashboard(dashboardId)
    if (!d || d.locked) return
    const idx = d.widgets.findIndex((w) => w.id === widgetId)
    if (idx !== -1) {
      snapshot()
      const [removed] = d.widgets.splice(idx, 1)
      if (import.meta.client && removed) void archiveWidget(removed)
    }
  }

  /**
   * Place a fresh copy on the active screen. Writes the cloned record FIRST
   * (WidgetBox reads its code on mount), then drops it at `at` or the next slot.
   */
  async function placeCopy(title: string, versions: WidgetVersion[], activeVersionId: string | null, at?: { x: number; y: number }) {
    const d = activeDashboard.value
    if (!d || d.locked) return
    snapshot()
    const newId = uid()
    if (versions.length) await createWidgetRecord(newId, versions, activeVersionId)
    const b = bounds()
    const geom = at ? dropGeometry(at, b) : nextSlotGeometry(d.widgets, b)
    d.widgets.push({ id: newId, title, ...geom })
  }

  /** Deploy a saved library widget as a fresh, independent copy. */
  async function deployFromLibrary(entry: LibraryEntry, at?: { x: number; y: number }) {
    await placeCopy(entry.title, entry.versions, entry.activeVersionId, at)
  }

  /** Deploy a copy of an already-open widget (dragged from the panel). */
  async function deployFromWidget(widgetId: string, at?: { x: number; y: number }) {
    const src = dashboards.value.flatMap((d) => d.widgets).find((w) => w.id === widgetId)
    if (!src) return
    const rec = await getWidgetRecord(widgetId)
    await placeCopy(src.title, rec?.versions ?? [], rec?.activeVersionId ?? null, at)
  }

  // Widget id currently highlighted from the side panel (hover, or a "locate"
  // click) — the matching canvas widget shows a highlight ring while it's set.
  const highlightWidgetId = useState<string | null>('nexow-highlight-widget', () => null)
  let highlightTimer: ReturnType<typeof setTimeout> | null = null

  /** Jump to a widget's screen and briefly highlight it so it's easy to spot. */
  function focusWidget(dashboardId: string, widgetId: string) {
    setActive(dashboardId)
    highlightWidgetId.value = widgetId
    if (highlightTimer) clearTimeout(highlightTimer)
    highlightTimer = setTimeout(() => {
      if (highlightWidgetId.value === widgetId) highlightWidgetId.value = null
      highlightTimer = null
    }, 1500)
  }

  /** Toggle the read-only lock on a dashboard. */
  function toggleLock(dashboardId?: string) {
    const d = getDashboard(dashboardId)
    if (!d) return
    snapshot()
    d.locked = !d.locked
  }

  /**
   * Toggle a per-widget flag (lock or header visibility). These are widget-level
   * preferences, so they stay editable even while the dashboard itself is locked.
   */
  function toggleWidgetLock(dashboardId: string, widgetId: string) {
    const w = getDashboard(dashboardId)?.widgets.find((w) => w.id === widgetId)
    if (!w) return
    snapshot()
    w.locked = !w.locked
  }

  function toggleWidgetHeader(dashboardId: string, widgetId: string) {
    const w = getDashboard(dashboardId)?.widgets.find((w) => w.id === widgetId)
    if (!w) return
    snapshot()
    w.headerHidden = !w.headerHidden
  }

  /** Remove every widget from a dashboard (no-op when locked). */
  function clearWidgets(dashboardId?: string) {
    const d = getDashboard(dashboardId)
    if (!d || d.locked) return
    snapshot()
    if (import.meta.client) for (const w of d.widgets) void archiveWidget(w)
    d.widgets = []
  }

  function updateWidget(dashboardId: string, widgetId: string, patch: Partial<Widget>) {
    const d = getDashboard(dashboardId)
    if (!d || d.locked) return
    const w = d.widgets.find((w) => w.id === widgetId)
    if (!w) return
    snapshot()
    Object.assign(w, patch)
  }

  function startResize(dashboardId: string, widgetId: string) {
    beginGesture()
    const d = getDashboard(dashboardId)
    if (!d) return
    resizeSnapshot = { dashboardId, widgetId, widgets: d.widgets.map((w) => ({ ...w })) }
  }

  function endResize() {
    endGesture()
    resizeSnapshot = null
  }

  /** Resize a widget with cascading push; writes back A and every pushed widget. */
  function resizeWidget(dashboardId: string, widgetId: string, desiredW: number, desiredH: number) {
    const d = getDashboard(dashboardId)
    if (!d || d.locked) return
    const b = bounds()
    if (!b.w || !b.h) return
    // Compute against the gesture's starting layout so the cascade is stable
    // across frames (the "fixed" far edges don't drift as widgets move).
    const base =
      resizeSnapshot && resizeSnapshot.widgetId === widgetId ? resizeSnapshot.widgets : d.widgets
    const rects: PxRect[] = base.map((w) => ({
      id: w.id,
      x: w.fx * b.w,
      y: w.fy * b.h,
      w: w.fw * b.w,
      h: w.fh * b.h
    }))
    const result = cascadeResize(rects, widgetId, desiredW, desiredH, b)
    if (!result) return
    for (const w of d.widgets) {
      const r = result.get(w.id)
      if (!r) continue
      w.fx = r.x / b.w
      w.fy = r.y / b.h
      w.fw = r.w / b.w
      w.fh = r.h / b.h
    }
  }

  return {
    dashboards,
    activeId,
    activeIndex,
    activeDashboard,
    canvasSize,
    setCanvasSize,
    setActive,
    goTo,
    addDashboard,
    removeDashboard,
    renameDashboard,
    moveDashboard,
    addWidget,
    removeWidget,
    toggleLock,
    toggleWidgetLock,
    toggleWidgetHeader,
    clearWidgets,
    updateWidget,
    startResize,
    endResize,
    resizeWidget,
    deployFromLibrary,
    deployFromWidget,
    highlightWidgetId,
    focusWidget,
    snapshot,
    beginGesture,
    endGesture,
    undo,
    redo,
    canUndo,
    canRedo
  }
}
