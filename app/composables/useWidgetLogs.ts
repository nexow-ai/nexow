// useWidgetLogs — buffered console/runtime logs for an agentic widget, extracted
// verbatim from WidgetBox.vue. Console output / runtime errors streamed up from
// WidgetRuntime are kept here (not in the runtime) so they survive when the editor
// unmounts the iframe; the editor's Logs tab reads them via a prop. Each version
// owns its log history, persisted in IndexedDB and reloaded when that version
// becomes active.
import type { Ref } from 'vue'
import {
  getVersionLogs,
  saveVersionLogs,
  clearVersionLogs,
  type WidgetLogEntry
} from '~/utils/widgetDb'

// How many recent log lines to hydrate when the widget (re)loads, so a refresh
// keeps recent history without pulling a potentially huge backlog.
const INITIAL_LOG_LIMIT = 100

export function useWidgetLogs(): {
  logs: Ref<WidgetLogEntry[]>
  activeVersionId: Ref<string | null>
  onLog(e: WidgetLogEntry): void
  clearLogs(): Promise<void>
  flushLogs(): Promise<void>
  hydrateFor(versionId: string | null): Promise<void>
} {
  const logs = ref<WidgetLogEntry[]>([])
  const activeVersionId = ref<string | null>(null)

  // Writes are batched: a chatty widget can emit many lines per second, so we
  // debounce the IndexedDB flush rather than persisting on every entry.
  let persistTimer: ReturnType<typeof setTimeout> | null = null

  async function flushLogs() {
    if (persistTimer) {
      clearTimeout(persistTimer)
      persistTimer = null
    }
    if (activeVersionId.value) await saveVersionLogs(activeVersionId.value, logs.value)
  }

  function onLog(entry: WidgetLogEntry) {
    logs.value.push(entry)
    // Cap retained history so a chatty widget can't grow the array unbounded.
    if (logs.value.length > 500) logs.value.splice(0, logs.value.length - 500)
    // Logs are ephemeral/non-critical, so a failed flush just warns (no toast) —
    // but it must still be caught so the fire-and-forget timer can't leak an
    // unhandled promise rejection on a quota error.
    if (!persistTimer)
      persistTimer = setTimeout(() => {
        void flushLogs().catch((err) => console.warn('[nexow] widget log flush failed', err))
      }, 800)
  }

  async function clearLogs() {
    logs.value = []
    if (persistTimer) {
      clearTimeout(persistTimer)
      persistTimer = null
    }
    if (activeVersionId.value) await clearVersionLogs(activeVersionId.value)
  }

  // Switch to a version's log history: hydrate the most recent lines for it so a
  // refresh keeps history; the running iframe appends new lines on top.
  async function hydrateFor(versionId: string | null) {
    activeVersionId.value = versionId
    logs.value = versionId ? await getVersionLogs(versionId, INITIAL_LOG_LIMIT) : []
  }

  // Don't lose logs buffered since the last debounced flush when the widget unmounts.
  onBeforeUnmount(flushLogs)

  return { logs, activeVersionId, onLog, clearLogs, flushLogs, hydrateFor }
}
