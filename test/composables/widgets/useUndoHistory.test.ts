// Protects the dashboard undo stack — the one place where a bug silently destroys a
// user's layout. What matters here is not "undo works" but the invariants the source
// comments were written around:
//   - a snapshot is the WHOLE persisted blob including activeWorkspaceId, so an undo
//     can never drop the user into a different workspace holding another one's layout,
//   - a drag/resize burst coalesces into ONE entry (the layout as the gesture began),
//   - the gesture-settled listeners always fire — on endGesture, on a mid-gesture
//     resetUndo, and on the self-heal — because a parked cross-tab adoption that never
//     lands means this device silently stops converging (and stops pushing) forever,
//   - a stuck gesture (an HTML5 `dragend` that never comes) self-heals after 30s,
//   - the stack is capped, and any new edit invalidates the redo branch.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { ref } from 'vue'
import { useUndoHistory, onGestureSettled } from '~/composables/widgets/useUndoHistory'
import type { PersistedState, Workspace } from '~/composables/widgets/useDashboards'

function workspace(id: string, screens: string[]): Workspace {
  return {
    id,
    name: id.toUpperCase(),
    dashboards: screens.map((s) => ({ id: s, name: s, widgets: [] })),
    activeDashboardId: screens[0] ?? ''
  }
}

/** Fresh ctx per test; the history stacks themselves are module-global (by design). */
function makeCtx() {
  const workspaces = ref<Workspace[]>([workspace('a', ['s1']), workspace('b', ['s2'])])
  const activeWorkspaceId = ref('a')
  const restoreMissingRecords = vi.fn(async (_state: PersistedState) => {})
  const history = useUndoHistory({ workspaces, activeWorkspaceId, restoreMissingRecords })
  return { workspaces, activeWorkspaceId, restoreMissingRecords, history }
}

/** Unregister every listener a test attached, whatever the test did. */
const offs: (() => void)[] = []
function listen(fn: (base: string | null) => void) {
  offs.push(onGestureSettled(fn))
}

describe('useUndoHistory', () => {
  beforeEach(() => {
    // resetUndo is the only public way to clear the module-level stacks.
    makeCtx().history.resetUndo()
  })

  afterEach(() => {
    while (offs.length) offs.pop()!()
    makeCtx().history.resetUndo()
  })

  it('restores the whole blob — layout AND the active workspace — before re-reading records', async () => {
    const { workspaces, activeWorkspaceId, restoreMissingRecords, history } = makeCtx()
    let workspaceCountWhenRestoreRan = -1
    restoreMissingRecords.mockImplementation(async () => {
      // Records are recreated BEFORE the layout is assigned, so a restored widget's
      // box mounts against data that already exists (no empty-flash race).
      workspaceCountWhenRestoreRan = workspaces.value.length
    })

    history.snapshot()
    workspaces.value = [...workspaces.value, workspace('c', ['s3'])]
    activeWorkspaceId.value = 'c'

    expect(await history.undo()).toBe(true)
    expect(workspaces.value.map((w) => w.id)).toEqual(['a', 'b'])
    expect(activeWorkspaceId.value).toBe('a')
    expect(restoreMissingRecords).toHaveBeenCalledTimes(1)
    expect(restoreMissingRecords.mock.calls[0]![0].workspaces.map((w) => w.id)).toEqual(['a', 'b'])
    expect(workspaceCountWhenRestoreRan).toBe(3)
  })

  it('redo re-applies exactly what the undo took away', async () => {
    const { workspaces, activeWorkspaceId, history } = makeCtx()
    history.snapshot()
    workspaces.value = [workspace('only', ['s9'])]
    activeWorkspaceId.value = 'only'

    await history.undo()
    expect(history.canRedo.value).toBe(true)
    expect(await history.redo()).toBe(true)
    expect(workspaces.value.map((w) => w.id)).toEqual(['only'])
    expect(activeWorkspaceId.value).toBe('only')
    expect(history.canUndo.value).toBe(true)
    expect(history.canRedo.value).toBe(false)
  })

  it('answers false — and changes nothing — with nothing to undo or redo', async () => {
    const { workspaces, restoreMissingRecords, history } = makeCtx()
    expect(history.canUndo.value).toBe(false)
    expect(history.canRedo.value).toBe(false)
    expect(await history.undo()).toBe(false)
    expect(await history.redo()).toBe(false)
    expect(restoreMissingRecords).not.toHaveBeenCalled()
    expect(workspaces.value.map((w) => w.id)).toEqual(['a', 'b'])
  })

  it('a new edit kills the redo branch', async () => {
    const { workspaces, history } = makeCtx()
    history.snapshot()
    workspaces.value = [workspace('x', ['sx'])]
    await history.undo()
    expect(history.canRedo.value).toBe(true)

    // Editing after an undo forks history; the abandoned branch must not come back.
    history.snapshot()
    expect(history.canRedo.value).toBe(false)
    expect(await history.redo()).toBe(false)
  })

  it('caps the stack so a long session cannot grow it unbounded', async () => {
    const { workspaces, history } = makeCtx()
    for (let i = 0; i < 55; i++) {
      history.snapshot()
      workspaces.value = [workspace(`gen-${i}`, ['s'])]
    }
    let steps = 0
    while (await history.undo()) steps++
    expect(steps).toBe(50)
    expect(history.canUndo.value).toBe(false)
  })

  it('coalesces a whole drag into one entry: the layout the gesture started from', async () => {
    const { workspaces, history } = makeCtx()
    history.beginGesture()
    // Every rAF frame of a drag calls snapshot(); none of them may push.
    for (let i = 0; i < 5; i++) {
      history.snapshot()
      workspaces.value = [workspace(`frame-${i}`, ['s'])]
    }
    expect(history.canUndo.value).toBe(false)
    history.endGesture()
    expect(history.canUndo.value).toBe(true)

    expect(await history.undo()).toBe(true)
    expect(workspaces.value.map((w) => w.id)).toEqual(['a', 'b'])
    // Exactly one entry for the whole gesture.
    expect(history.canUndo.value).toBe(false)
  })

  it('a re-entrant beginGesture keeps the original origin snapshot', async () => {
    const { workspaces, history } = makeCtx()
    history.beginGesture()
    workspaces.value = [workspace('mid', ['s'])]
    history.beginGesture() // e.g. a resize starting inside a drag
    workspaces.value = [workspace('end', ['s'])]
    history.endGesture()

    await history.undo()
    expect(workspaces.value.map((w) => w.id)).toEqual(['a', 'b'])
  })

  it('endGesture without a gesture pushes nothing and notifies nobody', () => {
    const { history } = makeCtx()
    const settled = vi.fn()
    listen(settled)
    history.endGesture()
    expect(history.canUndo.value).toBe(false)
    expect(settled).not.toHaveBeenCalled()
  })

  it('hands settled listeners the gesture BASE layout, with the gesture already over', () => {
    // The base snapshot is what lets a parked remote blob MERGE (replay this
    // gesture's frames on top) instead of one side being destroyed.
    const { workspaces, history } = makeCtx()
    const bases: (string | null)[] = []
    const gesturingInside: boolean[] = []
    listen((b) => {
      bases.push(b)
      gesturingInside.push(history.isGesturing())
    })

    history.beginGesture()
    workspaces.value = [workspace('dragged', ['s'])]
    history.endGesture()

    expect(gesturingInside).toEqual([false])
    const base = bases[0]
    // Narrow for JSON.parse: a null base would mean the gesture never snapshotted,
    // which is the failure this test exists to catch.
    if (typeof base !== 'string') throw new Error(`settled listener got ${String(base)}, not a snapshot`)
    const parsed = JSON.parse(base) as PersistedState
    expect(parsed.workspaces.map((w) => w.id)).toEqual(['a', 'b'])
    expect(parsed.activeWorkspaceId).toBe('a')
  })

  it('unregisters a settled listener', () => {
    const { history } = makeCtx()
    const settled = vi.fn()
    const off = onGestureSettled(settled)
    off()
    history.beginGesture()
    history.endGesture()
    expect(settled).not.toHaveBeenCalled()
  })

  it('a listener that throws never breaks the gesture flow', () => {
    // One bad subscriber must not strand every other adoption path mid-gesture.
    const { history } = makeCtx()
    const after = vi.fn()
    listen(() => {
      throw new Error('boom')
    })
    listen(after)

    history.beginGesture()
    expect(() => history.endGesture()).not.toThrow()
    expect(after).toHaveBeenCalledTimes(1)
    expect(history.isGesturing()).toBe(false)
    expect(history.canUndo.value).toBe(true)
  })

  it('resetUndo mid-gesture still ends the gesture, so nothing stays parked', () => {
    // A workspace switch during a drag: history is scoped per workspace session,
    // but anything waiting on "the gesture is over" must still be released.
    const { history } = makeCtx()
    const settled = vi.fn((_base: string | null) => {})
    listen(settled)

    history.snapshot()
    history.beginGesture()
    history.resetUndo()

    expect(settled).toHaveBeenCalledTimes(1)
    expect(settled.mock.calls[0]![0]).toBeTypeOf('string')
    expect(history.isGesturing()).toBe(false)
    expect(history.canUndo.value).toBe(false)
    expect(history.canRedo.value).toBe(false)
  })

  it('resetUndo outside a gesture notifies nobody', () => {
    const { history } = makeCtx()
    const settled = vi.fn()
    listen(settled)
    history.snapshot()
    history.resetUndo()
    expect(settled).not.toHaveBeenCalled()
    expect(history.canUndo.value).toBe(false)
  })

  it('reports a live gesture while it is genuinely running', () => {
    const { history } = makeCtx()
    history.beginGesture()
    expect(history.isGesturing()).toBe(true)
    history.endGesture()
    expect(history.isGesturing()).toBe(false)
  })

  it('self-heals a gesture whose dragend never arrived', () => {
    // The screen-tab / workspace-rail reorders can remove the very node the browser
    // would have fired `dragend` on. A leaked flag would hold cloud adoption AND
    // this device's pushes for the rest of the session — silent divergence.
    const { history } = makeCtx()
    const settled = vi.fn()
    listen(settled)

    history.beginGesture()
    expect(history.isGesturing()).toBe(true)

    vi.useFakeTimers()
    vi.setSystemTime(Date.now() + 31_000)
    try {
      expect(history.isGesturing()).toBe(false)
      // Settled properly, not just flipped: listeners fired and the gesture's
      // origin layout became a real undo entry.
      expect(settled).toHaveBeenCalledTimes(1)
      expect(history.canUndo.value).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not cut a long-but-live gesture short', () => {
    const { history } = makeCtx()
    history.beginGesture()
    vi.useFakeTimers()
    vi.setSystemTime(Date.now() + 29_000)
    try {
      expect(history.isGesturing()).toBe(true)
    } finally {
      vi.useRealTimers()
      history.endGesture()
    }
  })
})
