export interface Widget {
  id: string
  // Geometry stored as fractions of the canvas (0..1) so the layout scales
  // proportionally with the screen and never overflows.
  fx: number
  fy: number
  fw: number
  fh: number
  title: string
}

export interface Dashboard {
  id: string
  name: string
  widgets: Widget[]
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

/** Axis-aligned rectangle intersection test (shared by drag/resize/placement). */
export function rectsOverlap(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y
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

// Ensures the localStorage persistence watcher is registered only once,
// no matter how many components call useDashboards().
let persistenceBound = false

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

  // Whether the active screen still has room for at least a minimum-size widget.
  const canAddWidget = computed(() => {
    const b = bounds()
    const d = activeDashboard.value
    if (!d) return false
    return findFreeSlot(toPxRects(d.widgets, b), MIN_PX, b) !== null
  })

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

  /**
   * Add a widget to the first free slot. Falls back to the minimum size on a
   * crowded canvas, and refuses to add (returns false) when nothing fits — so
   * widgets never overlap and the canvas can't be over-filled.
   */
  function addWidget(dashboardId?: string): boolean {
    const d = dashboardId
      ? dashboards.value.find((d) => d.id === dashboardId)
      : activeDashboard.value
    if (!d) return false

    const b = bounds()
    const rects = toPxRects(d.widgets, b)

    let size = { ...DEFAULT_PX }
    let slot = findFreeSlot(rects, size, b)
    if (!slot) {
      size = { ...MIN_PX }
      slot = findFreeSlot(rects, size, b)
    }
    if (!slot) return false // no space left on this screen

    d.widgets.push({
      id: uid(),
      fx: slot.x / b.w,
      fy: slot.y / b.h,
      fw: size.w / b.w,
      fh: size.h / b.h,
      title: `Widget ${d.widgets.length + 1}`
    })
    return true
  }

  function removeWidget(dashboardId: string, widgetId: string) {
    const d = dashboards.value.find((d) => d.id === dashboardId)
    if (!d) return
    const idx = d.widgets.findIndex((w) => w.id === widgetId)
    if (idx !== -1) d.widgets.splice(idx, 1)
  }

  function updateWidget(dashboardId: string, widgetId: string, patch: Partial<Widget>) {
    const d = dashboards.value.find((d) => d.id === dashboardId)
    if (!d) return
    const w = d.widgets.find((w) => w.id === widgetId)
    if (w) Object.assign(w, patch)
  }

  return {
    dashboards,
    activeId,
    activeIndex,
    activeDashboard,
    canvasSize,
    setCanvasSize,
    canAddWidget,
    setActive,
    goTo,
    addDashboard,
    removeDashboard,
    renameDashboard,
    addWidget,
    removeWidget,
    updateWidget
  }
}
