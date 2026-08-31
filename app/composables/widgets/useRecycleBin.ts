// Recycle bin for removed widgets (SCALABILITY_BACKLOG #18/#19, FINDINGS #39).
//
// Extracted from useDashboards: when a widget is removed it's archived into the
// library and its IndexedDB record hard-deleted, but an undo needs the full data
// back (code/versions + runtime state + links), not just the empty layout box. So
// before deletion we snapshot the record into a bounded in-memory bin; restoring a
// layout via undo/redo recreates any record the bin still holds. This is a cohesive,
// self-contained subsystem (its own module-level bin + in-flight tracking), wired
// behind the useDashboards facade unchanged.
import {
  getWidgetRecord,
  snapshotWidgetForRecycle,
  restoreWidgetFromRecycle,
  type RecycledWidget
} from '~/widgets/db'
import type { PersistedState } from '~/composables/widgets/useDashboards'

// A removed widget's full IDB state, captured before deletion so an undo can restore
// the data, not just the layout box. Bounded; in-memory, session-scoped.
const _recycleBin = new Map<string, RecycledWidget>()
const _MAX_RECYCLE = 100
// In-flight recycle snapshots, keyed by widget id. A removal kicks off an async
// snapshot-then-hard-delete; an immediate undo must wait for these so the bin is
// populated (and the delete has landed) before it tries to restore records.
const _inFlightRecycle = new Map<string, Promise<void>>()

export function useRecycleBin() {
  const { archiveWidget } = useWidgetLibrary()
  // In-memory per-widget stores keyed by id; cleared on removal so they don't retain
  // entries for widgets that no longer exist (SCALABILITY_FINDINGS #49, #50).
  const widgetView = useWidgetView()
  const editorTabs = useWidgetEditorTab()
  const linkLogs = useLinkLogs()

  // Capture a widget's full IDB state into the recycle bin BEFORE archiveWidget
  // hard-deletes it, so an undo restores code + runtime state + links (not just the
  // empty layout box). Best-effort — archiving still runs even if the snapshot fails.
  function recycleAndArchive(widget: { id: string; title: string }): Promise<void> {
    const p = _doRecycleAndArchive(widget).finally(() => {
      if (_inFlightRecycle.get(widget.id) === p) _inFlightRecycle.delete(widget.id)
    })
    _inFlightRecycle.set(widget.id, p)
    return p
  }

  async function _doRecycleAndArchive(widget: { id: string; title: string }) {
    try {
      const snap = await snapshotWidgetForRecycle(widget.id)
      if (snap) {
        _recycleBin.set(widget.id, snap)
        if (_recycleBin.size > _MAX_RECYCLE) {
          const oldest = _recycleBin.keys().next().value
          if (oldest !== undefined) _recycleBin.delete(oldest)
        }
        // Drop log buckets for the links this removal cascades away.
        for (const l of snap.links) {
          const id = (l as { id?: string })?.id
          if (id) linkLogs.remove(id)
        }
      }
    } catch (err) {
      console.warn('[nexow] could not snapshot widget for undo recovery', err)
    }
    // Forget the removed widget's ephemeral view + generation state.
    widgetView.clear(widget.id)
    editorTabs.clear(widget.id)
    clearWidgetGeneration(widget.id)
    clearWidgetDraft(widget.id)
    await archiveWidget(widget)
  }

  // Before applying a restored layout, recreate any IDB record an undo/redo brings
  // back that was deleted on removal. Runs before the layout is assigned so the
  // widget's box mounts against an already-restored record (no empty-flash race).
  async function restoreMissingRecords(state: PersistedState): Promise<void> {
    if (!import.meta.client) return
    // Wait for any in-flight removal to finish snapshotting into the bin (and to
    // finish its hard-delete) so a fast undo doesn't race it into an empty box.
    if (_inFlightRecycle.size) await Promise.allSettled([..._inFlightRecycle.values()])
    if (!_recycleBin.size) return
    const ids: string[] = []
    const seen = new Set<string>()
    for (const ws of state.workspaces)
      for (const d of ws.dashboards)
        for (const w of d.widgets)
          if (_recycleBin.has(w.id) && !seen.has(w.id)) {
            seen.add(w.id)
            ids.push(w.id)
          }
    for (const id of ids) {
      try {
        if (await getWidgetRecord(id)) continue
        await restoreWidgetFromRecycle(_recycleBin.get(id)!)
      } catch (err) {
        console.warn('[nexow] could not restore widget data on undo/redo', err)
      }
    }
  }

  return { recycleAndArchive, restoreMissingRecords }
}
