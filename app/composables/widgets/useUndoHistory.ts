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
let _gestureStartedAt = 0
const _MAX_UNDO = 50
/**
 * A gesture still "in progress" after this long is STUCK, not slow, and is settled
 * automatically.
 *
 * Not paranoia — two real paths leak the flag. The screen-tab and workspace-rail
 * reorders use HTML5 drag-and-drop and depend on a `dragend` event to call
 * endGesture(), while reordering the list under the pointer on `dragenter` — which
 * can remove the very node the browser was going to fire `dragend` on. (The pointer
 * drag engine in useWidgetDrag is safe: pointerup, pointercancel and unmount all
 * settle it.)
 *
 * A leaked flag used to mean remote layout adoption was refused for the rest of the
 * session; now it would ALSO hold this device's cloud pushes. Both are silent
 * divergence, which is exactly the failure this whole area exists to prevent — so
 * the flag self-heals instead of trusting an event that may never come. 30s is far
 * longer than any real drag, so a genuine gesture is never cut short.
 */
const GESTURE_STALE_MS = 30_000

/**
 * Gesture-settled listeners. A remote layout blob that arrives MID-GESTURE cannot be
 * adopted on the spot (it would yank the widget out from under the pointer), so the
 * adoption paths park it and need to know the moment the gesture is over. The callback
 * carries the gesture's BASE snapshot (the layout as it was when the gesture began):
 * that is what lets the replay MERGE — re-apply the frames this gesture moved on top of
 * the adopted remote blob — instead of choosing which side to destroy.
 */
type GestureSettledFn = (baseSnap: string | null) => void
const _gestureSettled = new Set<GestureSettledFn>()

/** Register a listener for "a drag/resize gesture just ended". Returns the
 *  unregister function. Fired AFTER the gesture state is cleared, so isGesturing()
 *  is already false inside the callback. */
export function onGestureSettled(fn: GestureSettledFn): () => void {
  _gestureSettled.add(fn)
  return () => _gestureSettled.delete(fn)
}

function fireGestureSettled(baseSnap: string | null): void {
  for (const fn of _gestureSettled) {
    try {
      fn(baseSnap)
    } catch {
      /* a listener must never break the gesture flow */
    }
  }
}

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
    const wasGesturing = _inGesture
    const base = _gestureSnap
    _undoStack.length = 0
    _redoStack.length = 0
    _inGesture = false
    _gestureSnap = null
    undoLen.value = 0
    redoLen.value = 0
    // A reset that lands mid-gesture (workspace switch during a drag) still ENDS the
    // gesture — anything parked behind it must not stay parked forever.
    if (wasGesturing) fireGestureSettled(base)
  }

  function snapshot() {
    if (_inGesture) return
    _pushUndo(_snap())
  }

  function beginGesture() {
    if (!_inGesture) {
      _gestureSnap = _snap()
      _inGesture = true
      _gestureStartedAt = Date.now()
    }
  }

  function endGesture() {
    const wasGesturing = _inGesture
    const base = _gestureSnap
    if (_inGesture && _gestureSnap) {
      _pushUndo(_gestureSnap)
      _gestureSnap = null
    }
    _inGesture = false
    if (wasGesturing) fireGestureSettled(base)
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
   *  clobbering an in-progress gesture (e.g. a cross-tab blob adoption).
   *
   *  Self-heals a STUCK gesture (see GESTURE_STALE_MS): rather than reporting a flag
   *  no `dragend` will ever clear, it settles the gesture properly — firing the
   *  settled listeners, so a parked remote adoption lands instead of being stranded
   *  — and reports the truth. */
  function isGesturing(): boolean {
    if (_inGesture && Date.now() - _gestureStartedAt > GESTURE_STALE_MS) {
      endGesture()
      return false
    }
    return _inGesture
  }

  return { snapshot, beginGesture, endGesture, undo, redo, canUndo, canRedo, resetUndo, isGesturing }
}
