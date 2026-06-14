export interface Widget {
  id: string
  x: number
  y: number
  w: number
  h: number
  title: string
}

export interface Dashboard {
  id: string
  name: string
  widgets: Widget[]
}

const STORAGE_KEY = 'nexow:dashboards:v1'

const DEFAULT_WIDGET = { w: 280, h: 200 }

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

  function addWidget(dashboardId?: string) {
    const d = dashboardId
      ? dashboards.value.find((d) => d.id === dashboardId)
      : activeDashboard.value
    if (!d) return
    // Cascade new widgets slightly so they don't fully overlap.
    const offset = (d.widgets.length % 6) * 28
    d.widgets.push({
      id: uid(),
      x: 40 + offset,
      y: 40 + offset,
      w: DEFAULT_WIDGET.w,
      h: DEFAULT_WIDGET.h,
      title: `Widget ${d.widgets.length + 1}`
    })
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
