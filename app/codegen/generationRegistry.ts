// In-flight widget generations of this tab, keyed by widget id, so a run can be cancelled
// (Stop button) or aborted when the widget is removed, and so a page reload can wait for them.
//
// Its own module with no imports: the PWA update plugin asks it whether a build is running,
// and a plugin is in the first-visit bundle. Reached through useWidgetGeneration it pulled
// that composable and its imports into every first visit.

const controllers = new Map<string, AbortController>()
const idleListeners = new Set<() => void>()

function settled(): void {
  if (controllers.size) return
  for (const cb of idleListeners) cb()
}

/** Start an abortable run: cancels any prior in-flight run for this widget and
 *  returns the fresh controller (pass its signal to the transport). */
export function beginWidgetAbort(widgetId: string): AbortController {
  controllers.get(widgetId)?.abort()
  const controller = new AbortController()
  controllers.set(widgetId, controller)
  return controller
}

/** Clear the stored controller once a run settles (no-op if a newer run replaced it). */
export function endWidgetAbort(widgetId: string, controller: AbortController): void {
  if (controllers.get(widgetId) === controller) {
    controllers.delete(widgetId)
    settled()
  }
}

/** Cancel an in-flight run for a widget (Stop button / removal). */
export function abortWidgetGeneration(widgetId: string): void {
  const controller = controllers.get(widgetId)
  if (controller) {
    controller.abort()
    controllers.delete(widgetId)
    settled()
  }
}

/** No widget build is running in this tab: a page reload now would cut nothing short. */
export function isWidgetGenerationIdle(): boolean {
  return controllers.size === 0
}

/** Called each time the last running build of this tab settles; returns the unsubscribe. */
export function onWidgetGenerationsIdle(cb: () => void): () => void {
  idleListeners.add(cb)
  return () => idleListeners.delete(cb)
}
