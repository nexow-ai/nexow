// The stagger gate a crew starts behind.
//
// A prompt-cache entry becomes readable only once its response has begun. Lanes that
// share one system prompt and tool list but start at the same instant would each WRITE
// the whole prefix and read none of it — eight cache writes for one prefix. So lane 0
// goes first and the others wait for its first stream event (or a backstop timeout, so a
// lane 0 that never gets going cannot hold the crew). Lifted from the widget builder's
// planned team (widgetToolLoop runPlannedTeam), which measured exactly this.

/** How long the rest of a crew waits for lane 0's first stream event. */
export const CREW_STAGGER_MAX_MS = 12_000

export interface StaggerGate {
  /** Resolves when the first lane has started streaming (or the backstop fired). */
  ready: Promise<void>
  /** Called by the first lane on its first stream event (and on its death). Idempotent. */
  release: () => void
  /** Clears the backstop timer; call once the crew has settled. */
  dispose: () => void
}

export function createStaggerGate(maxWaitMs = CREW_STAGGER_MAX_MS): StaggerGate {
  let release = () => {}
  const ready = new Promise<void>((resolve) => {
    release = resolve
  })
  const timer = setTimeout(release, maxWaitMs)
  return {
    ready,
    release: () => {
      clearTimeout(timer)
      release()
    },
    dispose: () => clearTimeout(timer)
  }
}
