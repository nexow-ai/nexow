// useLinkLogs — console output / runtime errors captured from an inter-widget
// Link's sandbox, keyed by link id. A Link runs in a hidden iframe mounted by
// LinksHost (global), while its editor (LinksTab) lives in a different component
// tree — so, exactly like useWidgetBus, the buffer is a MODULE-LEVEL shared store
// both sides reach. Ephemeral (not persisted): Links are debugging glue, so the
// log history resets on reload rather than carrying a per-version IndexedDB trail.
import { reactive } from 'vue'
import type { WidgetLogEntry } from '~/utils/widgetDb'

// Mirrors the widget log cap (see useWidgetLogs) so a chatty Link can't grow the
// array unbounded.
const MAX_LOGS = 500

// Keyed by link id. A reactive object (not a Map) so Vue tracks per-id reads —
// LinksTab binds a computed to get(editingId) and re-renders as lines arrive.
const store = reactive<Record<string, WidgetLogEntry[]>>({})

export function useLinkLogs(): {
  get(linkId: string): WidgetLogEntry[]
  append(linkId: string, entry: WidgetLogEntry): void
  clear(linkId: string): void
  remove(linkId: string): void
} {
  function get(linkId: string): WidgetLogEntry[] {
    return store[linkId] ?? []
  }

  function append(linkId: string, entry: WidgetLogEntry) {
    const list = store[linkId] ?? (store[linkId] = [])
    list.push(entry)
    if (list.length > MAX_LOGS) list.splice(0, list.length - MAX_LOGS)
  }

  /** Empty a link's log buffer (keeps the key — used by the editor's clear button). */
  function clear(linkId: string) {
    if (store[linkId]) store[linkId] = []
  }

  /** Drop a deleted link's bucket entirely so the store can't accumulate dead
   *  linkId keys across a long session (SCALABILITY_FINDINGS #50). */
  function remove(linkId: string) {
    delete store[linkId]
  }

  return { get, append, clear, remove }
}
