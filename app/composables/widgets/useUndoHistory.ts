// Undo/redo history for the dashboard store (SCALABILITY_BACKLOG #18/#19).
//
// Extracted from useDashboards so the snapshot / gesture / undo-redo logic — and its
// module-level singleton stacks — live in one focused, testable place behind the same
// facade (useDashboards re-exports this API unchanged). It snapshots the ENTIRE
// persisted {workspaces, activeWorkspaceId} blob (metadata only; widget code/state
// live in IndexedDB), so an undo restores the whole layout atomically and stays
// self-consistent — it also restores the active workspace, so undo can't corrupt into
// a mismatched context. History is app-global (mirroring the single global toolbar
// undo button) but reset on an explicit workspace switch or cross-tab adoption (#41).
import { computed, type Ref } from 'vue'
import type { PersistedState, Workspace } from '~/composables/widgets/useDashboards'

// Module-level singletons (client lifetime): one global stack, capped so it can't
// grow unbounded. `_inGesture`/`_gestureSnap` coalesce a drag/resize burst into a
// single undo entry (the gesture's origin layout).
const _undoStack: string[] = []
const _redoStack: string[] = []
let _inGesture = false
let _gestureSnap: string | null = null
const _MAX_UNDO = 50

export function useUndoHistory(ctx: {
  workspaces: Ref<Workspace[]>
  activeWorkspaceId: Ref<string>
  // Recreate any IndexedDB record a restored layout brings back (recycle bin).
  restoreMissingRecords: (state: PersistedState) => Promise<void>
}) {
  const undoLen = useState('nexow-undo-len', () => 0)
  const redoLen = useState('nexow-redo-len', () => 0)
  const canUndo = computed(() => undoLen.value > 0)
  const canRedo = computed(() => redoLen.value > 0)

  function _snap(): string {
    return JSON.stringify({ workspaces: ctx.workspaces.value, activeWorkspaceId: ctx.activeWorkspaceId.value })
  }

  function _pushUndo(serialized: string) {
    _undoStack.push(serialized)
    if (_undoStack.length > _MAX_UNDO) _undoStack.shift()
    _redoStack.length = 0
    undoLen.value = _undoStack.length
    redoLen.value = 0
  }

  // Undo/redo history is scoped per workspace SESSION: an explicit workspace switch
  // (or adopting another tab's blob) starts fresh, so undo can never silently jump
  // the user back into a different workspace (#41).
  function resetUndo() {
    _undoStack.length = 0
    _redoStack.length = 0
    _inGesture = false
    _gestureSnap = null
    undoLen.value = 0
    redoLen.value = 0
  }

  function snapshot() {
    if (_inGesture) return
    _pushUndo(_snap())
  }

  function beginGesture() {
    if (!_inGesture) {
      _gestureSnap = _snap()
      _inGesture = true
    }
  }

  function endGesture() {
    if (_inGesture && _gestureSnap) {
      _pushUndo(_gestureSnap)
      _gestureSnap = null
    }
    _inGesture = false
  }

  async function undo(): Promise<boolean> {
    if (!_undoStack.length) return false
    _redoStack.push(_snap())
    const prev = JSON.parse(_undoStack.pop()!) as PersistedState
    await ctx.restoreMissingRecords(prev)
    ctx.workspaces.value = prev.workspaces
    ctx.activeWorkspaceId.value = prev.activeWorkspaceId
    undoLen.value = _undoStack.length
    redoLen.value = _redoStack.length
    return true
  }

  async function redo(): Promise<boolean> {
    if (!_redoStack.length) return false
    _undoStack.push(_snap())
    const next = JSON.parse(_redoStack.pop()!) as PersistedState
    await ctx.restoreMissingRecords(next)
    ctx.workspaces.value = next.workspaces
    ctx.activeWorkspaceId.value = next.activeWorkspaceId
    undoLen.value = _undoStack.length
    redoLen.value = _redoStack.length
    return true
  }

  /** Whether a resize/drag gesture is currently coalescing — so callers can avoid
   *  clobbering an in-progress gesture (e.g. a cross-tab blob adoption). */
  function isGesturing(): boolean {
    return _inGesture
  }

  return { snapshot, beginGesture, endGesture, undo, redo, canUndo, canRedo, resetUndo, isGesturing }
}
