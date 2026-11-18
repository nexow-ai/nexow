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
import { drainWidgetData } from '~/widgets/dataCollab/persistence'
import { beginWidgetDataOperation, widgetDataScopeKey } from '~/widgets/db/operationScope'
import { captureWidgetDataArchiveBinding, validateWidgetDataArchiveRestore } from '~/widgets/dataCollab/archiveBinding'
import { versionFiles } from '~/widgets/files'
import { clearSandboxStorage } from '~/widgets/sandbox/origin'

// A removed widget's full IDB state, captured before deletion so an undo can restore
// the data, not just the layout box. Bounded; in-memory, session-scoped.
const _recycleBin = new Map<string, { scope: string, snapshot: RecycledWidget }>()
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
    const key = `${widgetDataScopeKey()}\u0000${widget.id}`
    const p = _doRecycleAndArchive(widget).finally(() => {
      if (_inFlightRecycle.get(key) === p) _inFlightRecycle.delete(key)
    })
    _inFlightRecycle.set(key, p)
    return p
  }

  async function _doRecycleAndArchive(widget: { id: string; title: string }) {
    const operation = beginWidgetDataOperation()
    const scope = widgetDataScopeKey()
    try {
      // Capture the latest input rather than the previous host debounce. A failed
      // drain must not proceed to the destructive archive/delete cascade.
      await drainWidgetData(widget.id)
      operation.assert()
      try {
        const dataSession = await captureWidgetDataArchiveBinding(widget.id)
        operation.assert()
        const snap = dataSession ? await snapshotWidgetForRecycle(widget.id, dataSession) : await snapshotWidgetForRecycle(widget.id)
        operation.assert()
        if (snap) {
          _recycleBin.set(widget.id, { scope, snapshot: snap })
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
        operation.assert()
        console.warn('[nexow] could not snapshot widget for undo recovery', err)
      }
      // Forget the removed widget's ephemeral view + generation state.
      widgetView.clear(widget.id)
      editorTabs.clear(widget.id)
      clearWidgetGeneration(widget.id)
      clearWidgetDraft(widget.id)
      await archiveWidget(widget)
      operation.assert()
      // The widget's own origin (localStorage/IndexedDB/cookies on the sandbox host) goes with
      // it. An undo restores ctx.store, which lives in the app, not that frame-local storage.
      clearSandboxStorage(widget.id)
    } finally { operation.dispose() }
  }

  // Before applying a restored layout, recreate any IDB record an undo/redo brings
  // back that was deleted on removal. Runs before the layout is assigned so the
  // widget's box mounts against an already-restored record (no empty-flash race).
  async function restoreMissingRecords(state: PersistedState): Promise<void> {
    if (!import.meta.client) return
    const operation = beginWidgetDataOperation()
    const scope = widgetDataScopeKey()
    try {
      // Wait for any in-flight removal to finish snapshotting into the bin (and to
      // finish its hard-delete) so a fast undo doesn't race it into an empty box.
      const pending = [..._inFlightRecycle].filter(([key]) => key.startsWith(`${scope}\u0000`)).map(([, promise]) => promise)
      if (pending.length) await Promise.allSettled(pending)
      operation.assert()
      if (!_recycleBin.size) return
      const ids: string[] = []
      const seen = new Set<string>()
      for (const ws of state.workspaces)
        for (const d of ws.dashboards)
          for (const w of d.widgets)
            if (_recycleBin.get(w.id)?.scope === scope && !seen.has(w.id)) {
              seen.add(w.id)
              ids.push(w.id)
            }
      for (const id of ids) {
        try {
          const entry = _recycleBin.get(id)
          if (!entry || entry.scope !== scope) continue
          if (entry.snapshot.dataSession) {
            const source = entry.snapshot.record.versions.find(version => version.id === entry.snapshot.record.activeVersionId)
            await validateWidgetDataArchiveRestore(entry.snapshot.dataSession, source ? versionFiles(source) : undefined)
            operation.assert()
          }
          const record = await getWidgetRecord(id)
          operation.assert()
          if (record) continue
          await restoreWidgetFromRecycle(entry.snapshot)
          operation.assert()
        } catch (err) {
          operation.assert()
          if (_recycleBin.get(id)?.snapshot.dataSession) throw err
          console.warn('[nexow] could not restore widget data on undo/redo', err)
        }
      }
    } finally { operation.dispose() }
  }

  return { recycleAndArchive, restoreMissingRecords }
}
