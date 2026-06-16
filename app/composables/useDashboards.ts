import {
  deleteWidgetRecord,
  getWidgetRecord,
  saveToLibrary,
  getLibrary,
  renameLibraryEntry,
  deleteLibraryEntry,
  createWidgetRecord,
  type LibraryEntry,
  type WidgetVersion
} from '~/utils/widgetDb'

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

// Preferred / minimum widget sizes, expressed in pixels and converted to
// fractions against the live canvas when a widget is created.
const DEFAULT_PX = { w: 280, h: 200 }
const MIN_PX = { w: 140, h: 100 }

interface Rect {
  x: number
  y: number
  w: number
  h: number
}

interface PxRect extends Rect {
  id: string
}

/** Axis-aligned rectangle intersection test (shared by drag/resize/placement). */
export function rectsOverlap(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y
}

function overlapEps(a: PxRect, b: PxRect, eps = 0.5): boolean {
  return a.x < b.x + b.w - eps && a.x + a.w - eps > b.x && a.y < b.y + b.h - eps && a.y + a.h - eps > b.y
}

/** Project fractional widget geometry into pixel rectangles for a given canvas. */
function toPxRects(widgets: Widget[], bounds: { w: number; h: number }): Rect[] {
  return widgets.map((w) => ({
    x: w.fx * bounds.w,
    y: w.fy * bounds.h,
    w: w.fw * bounds.w,
    h: w.fh * bounds.h
  }))
}

/** Scan the canvas for the first pixel position where `size` fits without overlap. */
function findFreeSlot(rects: Rect[], size: { w: number; h: number }, bounds: { w: number; h: number }) {
  const margin = 24
  const step = 20
  for (let y = margin; y + size.h <= bounds.h - margin; y += step) {
    for (let x = margin; x + size.w <= bounds.w - margin; x += step) {
      const rect = { x, y, w: size.w, h: size.h }
      if (!rects.some((o) => rectsOverlap(rect, o))) return { x, y }
    }
  }
  return null
}

/**
 * Pick where a new widget should go on `d`: prefer an empty slot (default then
 * minimum size); if the board is full, make room by splitting the largest
 * widget in half — so placement never fails. Returns the fractional geometry
 * and, in the split case, shrinks the largest widget as a side effect.
 */
function nextSlotGeometry(d: Dashboard, b: { w: number; h: number }): {
  fx: number
  fy: number
  fw: number
  fh: number
} {
  const rects = toPxRects(d.widgets, b)
  let size = { ...DEFAULT_PX }
  let slot = findFreeSlot(rects, size, b)
  if (!slot) {
    size = { ...MIN_PX }
    slot = findFreeSlot(rects, size, b)
  }
  if (slot) return { fx: slot.x / b.w, fy: slot.y / b.h, fw: size.w / b.w, fh: size.h / b.h }

  if (!d.widgets.length) return { fx: 0.04, fy: 0.06, fw: DEFAULT_PX.w / b.w, fh: DEFAULT_PX.h / b.h }

  let largest = d.widgets[0]!
  for (const w of d.widgets) if (w.fw * w.fh > largest.fw * largest.fh) largest = w
  if (largest.fw * b.w >= largest.fh * b.h) {
    const half = largest.fw / 2
    const geom = { fx: largest.fx + half, fy: largest.fy, fw: half, fh: largest.fh }
    largest.fw = half
    return geom
  }
  const half = largest.fh / 2
  const geom = { fx: largest.fx, fy: largest.fy + half, fw: largest.fw, fh: half }
  largest.fh = half
  return geom
}

// ---------------------------------------------------------------------------
// Cascade resize engine
//
// Resizing widget A (top-left fixed, bottom-right handle) pushes the chain of
// widgets its growing edges run into. Each pushed widget shrinks (far edge
// fixed); once at minimum size it is displaced, pushing whatever IT touches —
// the push cascades until it hits the screen edge, at which point A is capped.
// The right and bottom edges are solved independently then merged.
// ---------------------------------------------------------------------------

function cascadeResize(
  rects: PxRect[],
  id: string,
  desiredW: number,
  desiredH: number,
  screen: { w: number; h: number }
): Map<string, PxRect> | null {
  const orig = new Map(rects.map((r) => [r.id, { ...r }]))
  const A = orig.get(id)
  if (!A) return null
  const ax = A.x
  const ay = A.y
  const newW = Math.max(MIN_PX.w, Math.min(desiredW, screen.w - ax))
  const newH = Math.max(MIN_PX.h, Math.min(desiredH, screen.h - ay))

  // Resolve the horizontal cascade for a candidate right edge `R`.
  // Returns the resulting rects, or null if a widget is pushed off-screen.
  function resolveRight(R: number): Map<string, PxRect> | null {
    const work = new Map<string, PxRect>([...orig].map(([k, v]) => [k, { ...v }]))
    const a = work.get(id)!
    a.w = R - ax
    // Keep A's ORIGINAL height here: the horizontal cascade must only touch
    // widgets that share A's original rows. Using newH would let a widened-and-
    // taller A catch a pure right-neighbour and push it down in the merge.
    a.h = A.h
    const others = [...orig.values()].filter((r) => r.id !== id).sort((p, q) => p.x - q.x)
    const placed: PxRect[] = [a]
    for (const o of others) {
      // A neighbour touching the pusher's edge is GLUED to it (follows both ways,
      // so it grows when the pusher retreats); one with a gap is only pushed.
      let gapMax = o.x
      let glued: number | null = null
      for (const p of placed) {
        const op = orig.get(p.id)!
        if (op.x > o.x + 0.01) continue // p must originate to the left
        const vOverlap = o.y < p.y + p.h && o.y + o.h > p.y
        if (!vOverlap) continue
        const cand = p.x + p.w
        if (Math.abs(o.x - (op.x + op.w)) < 2) glued = glued === null ? cand : Math.max(glued, cand)
        else if (cand > gapMax) gapMax = cand
      }
      const req = glued !== null ? (gapMax > o.x + 0.01 ? Math.max(glued, gapMax) : glued) : gapMax
      const wi = work.get(o.id)!
      if (Math.abs(req - o.x) > 0.01) {
        const right = o.x + o.w // far edge fixed
        if (right - req >= MIN_PX.w - 0.01) {
          wi.x = req
          wi.w = right - req // shrink (or grow when glued and req < o.x)
        } else {
          wi.x = req
          wi.w = MIN_PX.w // at minimum: displace
          if (req + MIN_PX.w > screen.w + 0.5) return null
        }
      }
      placed.push(wi)
    }
    return work
  }

  function resolveBottom(B: number): Map<string, PxRect> | null {
    const work = new Map<string, PxRect>([...orig].map(([k, v]) => [k, { ...v }]))
    const a = work.get(id)!
    a.h = B - ay
    // Keep A's ORIGINAL width here (mirror of resolveRight): the vertical cascade
    // must only touch widgets sharing A's original columns, never a right-neighbour.
    a.w = A.w
    const others = [...orig.values()].filter((r) => r.id !== id).sort((p, q) => p.y - q.y)
    const placed: PxRect[] = [a]
    for (const o of others) {
      let gapMax = o.y
      let glued: number | null = null
      for (const p of placed) {
        const op = orig.get(p.id)!
        if (op.y > o.y + 0.01) continue
        const hOverlap = o.x < p.x + p.w && o.x + o.w > p.x
        if (!hOverlap) continue
        const cand = p.y + p.h
        if (Math.abs(o.y - (op.y + op.h)) < 2) glued = glued === null ? cand : Math.max(glued, cand)
        else if (cand > gapMax) gapMax = cand
      }
      const req = glued !== null ? (gapMax > o.y + 0.01 ? Math.max(glued, gapMax) : glued) : gapMax
      const wi = work.get(o.id)!
      if (Math.abs(req - o.y) > 0.01) {
        const bottom = o.y + o.h
        if (bottom - req >= MIN_PX.h - 0.01) {
          wi.y = req
          wi.h = bottom - req
        } else {
          wi.y = req
          wi.h = MIN_PX.h
          if (req + MIN_PX.h > screen.h + 0.5) return null
        }
      }
      placed.push(wi)
    }
    return work
  }

  // Binary-search the furthest feasible edge (feasibility is monotonic).
  function maxFeasible(resolve: (v: number) => Map<string, PxRect> | null, lo: number, hi: number) {
    if (resolve(hi)) return hi
    let l = lo
    let h = hi
    for (let i = 0; i < 22; i++) {
      const mid = (l + h) / 2
      if (resolve(mid)) l = mid
      else h = mid
    }
    return l
  }

  const horiz = resolveRight(maxFeasible(resolveRight, ax + MIN_PX.w, ax + newW))
  const vert = resolveBottom(maxFeasible(resolveBottom, ay + MIN_PX.h, ay + newH))
  if (!horiz || !vert) return null

  // Merge: A takes its width from the horizontal pass, height from the vertical
  // pass; right-pushed widgets from horiz, bottom-pushed widgets from vert.
  const result = new Map<string, PxRect>([...orig].map(([k, v]) => [k, { ...v }]))
  const aRes = result.get(id)!
  aRes.w = horiz.get(id)!.w
  aRes.h = vert.get(id)!.h
  for (const [k, r] of horiz) {
    if (k === id) continue
    const o = orig.get(k)!
    if (Math.abs(r.x - o.x) > 0.01 || Math.abs(r.w - o.w) > 0.01) {
      const rr = result.get(k)!
      rr.x = r.x
      rr.w = r.w
    }
  }
  for (const [k, r] of vert) {
    if (k === id) continue
    const o = orig.get(k)!
    if (Math.abs(r.y - o.y) > 0.01 || Math.abs(r.h - o.h) > 0.01) {
      const rr = result.get(k)!
      rr.y = r.y
      rr.h = r.h
    }
  }

  // Final guard: reject if the merged layout overlaps anywhere.
  const arr = [...result.values()]
  for (let i = 0; i < arr.length; i++) {
    for (let j = i + 1; j < arr.length; j++) {
      if (overlapEps(arr[i]!, arr[j]!)) return null
    }
  }
  return result
}

// Ensures the localStorage persistence watcher is registered only once,
// no matter how many components call useDashboards().
let persistenceBound = false

// Snapshot of a widget layout taken when a resize gesture starts, so every
// frame's cascade is computed against the gesture's origin (no drift).
let resizeSnapshot: { dashboardId: string; widgetId: string; widgets: Widget[] } | null = null

function uid(): string {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID()
  return Math.random().toString(36).slice(2, 11)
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
    const d = createDashboard(`Screen ${dashboards.value.length + 1}`)
    dashboards.value.push(d)
    activeId.value = d.id
    return d
  }

  function removeDashboard(id: string) {
    if (dashboards.value.length <= 1) return
    const idx = dashboards.value.findIndex((d) => d.id === id)
    if (idx === -1) return
    dashboards.value.splice(idx, 1)
    if (activeId.value === id) {
      const next = dashboards.value[Math.max(0, idx - 1)]
      if (next) activeId.value = next.id
    }
  }

  function renameDashboard(id: string, name: string) {
    const d = dashboards.value.find((d) => d.id === id)
    if (d) d.name = name.trim() || d.name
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
    const title = `Widget ${d.widgets.length + 1}`
    d.widgets.push({ id: uid(), title, ...nextSlotGeometry(d, bounds()) })
    return true
  }

  /** Reactive mirror of the persisted widget library (loaded on demand). */
  const library = useState<LibraryEntry[]>('nexow-widget-library', () => [])
  // Whether the side panel is expanded. Shared state so the header button and
  // the in-flow panel (which shrinks the whole app) stay in sync.
  const libraryOpen = useState<boolean>('nexow-library-open', () => false)

  async function loadLibrary() {
    if (import.meta.client) library.value = await getLibrary()
  }

  /** Active version's code in a version list (used to dedupe library snapshots). */
  function activeCodeOf(versions: WidgetVersion[], activeVersionId: string | null): string | undefined {
    return (versions.find((v) => v.id === activeVersionId) ?? versions[versions.length - 1])?.code
  }

  /**
   * Save a snapshot of a widget's version history into the library, refreshing
   * the reactive list. Skips when an identical snapshot (same active code)
   * already exists, so re-saving or closing an unchanged widget never piles up
   * duplicates.
   */
  async function snapshotToLibrary(title: string, versions: WidgetVersion[], activeVersionId: string | null) {
    if (!import.meta.client || !versions.length) return
    const code = activeCodeOf(versions, activeVersionId)
    const current = await getLibrary()
    const dup = current.some((e) => activeCodeOf(e.versions, e.activeVersionId) === code)
    if (!dup) await saveToLibrary({ title, versions, activeVersionId })
    library.value = await getLibrary()
  }

  /** Snapshot a live widget (by id) into the library — called after each edit. */
  async function saveWidgetToLibrary(widgetId: string, title: string) {
    const rec = await getWidgetRecord(widgetId)
    if (rec) await snapshotToLibrary(title, rec.versions, rec.activeVersionId)
  }

  /**
   * Archive a closed widget into the library (instead of losing it), then drop
   * its now-orphaned instance record. Empty widgets carry nothing worth saving,
   * so they're just deleted.
   */
  async function archiveWidget(widget: Widget) {
    const rec = await getWidgetRecord(widget.id)
    if (rec && rec.versions.length) await snapshotToLibrary(widget.title, rec.versions, rec.activeVersionId)
    await deleteWidgetRecord(widget.id)
  }

  function removeWidget(dashboardId: string, widgetId: string) {
    const d = getDashboard(dashboardId)
    if (!d || d.locked) return
    const idx = d.widgets.findIndex((w) => w.id === widgetId)
    if (idx !== -1) {
      const [removed] = d.widgets.splice(idx, 1)
      if (import.meta.client && removed) void archiveWidget(removed)
    }
  }

  /** Fractional geometry for a copy dropped at canvas pixel point `at`. */
  function dropGeometry(at: { x: number; y: number }, b: { w: number; h: number }) {
    const w = DEFAULT_PX.w
    const h = DEFAULT_PX.h
    const x = Math.max(0, Math.min(at.x - w / 2, b.w - w))
    const y = Math.max(0, Math.min(at.y - h / 2, b.h - h))
    return { fx: x / b.w, fy: y / b.h, fw: w / b.w, fh: h / b.h }
  }

  /**
   * Place a fresh copy on the active screen. Writes the cloned record FIRST
   * (WidgetBox reads its code on mount), then drops it at `at` or the next slot.
   */
  async function placeCopy(title: string, versions: WidgetVersion[], activeVersionId: string | null, at?: { x: number; y: number }) {
    const d = activeDashboard.value
    if (!d || d.locked) return
    const newId = uid()
    if (versions.length) await createWidgetRecord(newId, versions, activeVersionId)
    const b = bounds()
    const geom = at ? dropGeometry(at, b) : nextSlotGeometry(d, b)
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

  async function renameLibrary(id: string, title: string) {
    const next = title.trim()
    if (!next) return
    await renameLibraryEntry(id, next)
    const e = library.value.find((x) => x.id === id)
    if (e) e.title = next
  }

  async function removeFromLibrary(id: string) {
    await deleteLibraryEntry(id)
    const idx = library.value.findIndex((x) => x.id === id)
    if (idx !== -1) library.value.splice(idx, 1)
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
    if (d) d.locked = !d.locked
  }

  /**
   * Toggle a per-widget flag (lock or header visibility). These are widget-level
   * preferences, so they stay editable even while the dashboard itself is locked.
   */
  function toggleWidgetLock(dashboardId: string, widgetId: string) {
    const w = getDashboard(dashboardId)?.widgets.find((w) => w.id === widgetId)
    if (w) w.locked = !w.locked
  }

  function toggleWidgetHeader(dashboardId: string, widgetId: string) {
    const w = getDashboard(dashboardId)?.widgets.find((w) => w.id === widgetId)
    if (w) w.headerHidden = !w.headerHidden
  }

  /** Remove every widget from a dashboard (no-op when locked). */
  function clearWidgets(dashboardId?: string) {
    const d = getDashboard(dashboardId)
    if (!d || d.locked) return
    if (import.meta.client) for (const w of d.widgets) void archiveWidget(w)
    d.widgets = []
  }

  function updateWidget(dashboardId: string, widgetId: string, patch: Partial<Widget>) {
    const d = getDashboard(dashboardId)
    if (!d || d.locked) return
    const w = d.widgets.find((w) => w.id === widgetId)
    if (w) Object.assign(w, patch)
  }

  function startResize(dashboardId: string, widgetId: string) {
    const d = getDashboard(dashboardId)
    if (!d) return
    resizeSnapshot = { dashboardId, widgetId, widgets: d.widgets.map((w) => ({ ...w })) }
  }

  function endResize() {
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
    library,
    libraryOpen,
    loadLibrary,
    deployFromLibrary,
    deployFromWidget,
    saveWidgetToLibrary,
    renameLibrary,
    removeFromLibrary,
    highlightWidgetId,
    focusWidget
  }
}
