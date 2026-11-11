// Per-lane Stop: one AbortController per lane id, created on first ask. The board's Stop
// button aborts it in the browser; a server run aborts it when the owner's stop lands
// on the crew_lane_stops table (see server/utils/crewLaneStops.ts). A lane that is
// stopped before it starts never opens its credit hold.

export interface LaneStops {
  signalFor: (laneId: string) => AbortSignal
  stop: (laneId: string) => void
  isStopped: (laneId: string) => boolean
}

export function createLaneStops(): LaneStops {
  const controllers = new Map<string, AbortController>()
  const get = (laneId: string) => {
    let c = controllers.get(laneId)
    if (!c) {
      c = new AbortController()
      controllers.set(laneId, c)
    }
    return c
  }
  return {
    signalFor: (laneId) => get(laneId).signal,
    stop: (laneId) => get(laneId).abort(),
    isStopped: (laneId) => controllers.get(laneId)?.signal.aborted ?? false
  }
}

// ── Crews running in THIS tab ────────────────────────────────────────────
// A crew on the user's own key runs in the browser; its board's Stop button reaches
// the lane through this registry (keyed by the director's run_agents id, which every
// lane id starts with — see laneId()).

const localCrews = new Map<string, LaneStops>()

export function registerLaneStops(directorUseId: string): LaneStops & { release: () => void } {
  const stops = createLaneStops()
  localCrews.set(directorUseId, stops)
  return {
    ...stops,
    release: () => {
      if (localCrews.get(directorUseId) === stops) localCrews.delete(directorUseId)
    }
  }
}

/** Stop a lane of a crew running in this tab. False when no such crew runs here. */
export function stopLocalLane(laneId: string): boolean {
  const director = laneId.slice(0, laneId.lastIndexOf('~'))
  const stops = localCrews.get(director)
  if (!stops) return false
  stops.stop(laneId)
  return true
}

/** Stop a lane of a crew registered under an explicit scope (the widget builder keys its
 *  in-tab teams by widget: its lane ids — `plan~1`, `<toolu>~1` — repeat across widgets). */
export function stopLocalLaneIn(scope: string, laneId: string): boolean {
  const stops = localCrews.get(scope)
  if (!stops) return false
  stops.stop(laneId)
  return true
}

/** The scope a widget's in-tab build team registers its lane stops under. */
export function widgetLaneScope(widgetId: string): string {
  return `widget:${widgetId}`
}
