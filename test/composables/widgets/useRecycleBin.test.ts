// Protects the undo-recovery path for a REMOVED widget. Removing a widget archives it
// into the library and HARD-DELETES its IndexedDB record, so without this subsystem an
// undo would bring back an empty layout box where the user's code, runtime state and
// links used to be (SCALABILITY_FINDINGS #39).
//
// The load-bearing behaviours, all of them failure-ordering rather than happy path:
//   - the snapshot is taken BEFORE archiveWidget deletes the record,
//   - archiving still happens when the snapshot is unavailable or throws,
//   - an undo fired immediately after a removal WAITS for that in-flight snapshot —
//     the race that otherwise restores nothing,
//   - a record that still exists is never overwritten by a stale bin entry,
//   - one bad restore doesn't abort the rest of the layout, and
//   - the bin is bounded, so a long session can't grow it forever.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { ref } from 'vue'
import type { SupabaseClient } from '@supabase/supabase-js'
import { setSyncSession } from '~/sync/session'
import { setStorageMode } from '~/sync/mode'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { useRecycleBin } from '~/composables/widgets/useRecycleBin'
import { useWidgetView } from '~/composables/widgets/useWidgetView'
import { useLinkLogs } from '~/composables/links/useLinkLogs'
import { getWidgetRecord, snapshotWidgetForRecycle, restoreWidgetFromRecycle } from '~/widgets/db'
import type { RecycledWidget } from '~/widgets/db'
import { registerWidgetDataFlush } from '~/widgets/dataCollab/persistence'
import type { PersistedState } from '~/composables/widgets/useDashboards'

const { archiveWidget } = vi.hoisted(() => ({
  archiveWidget: vi.fn(async (_w: { id: string; title: string }) => {})
}))

// The library is the thing that deletes the record; stubbing it keeps this test on
// the recycle contract (snapshot first, archive after) without touching IndexedDB.
mockNuxtImport('useWidgetLibrary', () => () => ({ archiveWidget }))

vi.mock('~/widgets/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/widgets/db')>()),
  getWidgetRecord: vi.fn(async (_id: string) => undefined as unknown),
  snapshotWidgetForRecycle: vi.fn(async (_id: string) => null as RecycledWidget | null),
  restoreWidgetFromRecycle: vi.fn(async (_snap: RecycledWidget) => {})
}))

const mockedSnapshot = vi.mocked(snapshotWidgetForRecycle)
const mockedRestore = vi.mocked(restoreWidgetFromRecycle)
const mockedGetRecord = vi.mocked(getWidgetRecord)

/** A recycle snapshot shaped like the real one, with optional link ids. */
function snap(id: string, linkIds: string[] = []): RecycledWidget {
  return {
    record: { widgetId: id, versions: [], activeVersionId: null } as unknown as RecycledWidget['record'],
    state: { counter: 1 },
    links: linkIds.map((l) => ({ id: l, sourceWidgetId: id })),
    attachments: [],
    data: [{ widgetId: id, key: 'todo:a', value: { text: 'Keep', done: false }, updatedAt: 1 }]
  }
}

/** A persisted layout mentioning `ids` (optionally spread over two screens). */
function layoutWith(ids: string[], opts: { twice?: boolean } = {}): PersistedState {
  const widgets = ids.map((id, i) => ({ id, fx: 0, fy: 0, fw: 0.2, fh: 0.2, title: `W${i}` }))
  const dashboards = [{ id: 'd1', name: 'S1', widgets }]
  if (opts.twice) dashboards.push({ id: 'd2', name: 'S2', widgets: [...widgets] })
  return {
    workspaces: [{ id: 'ws1', name: 'WS', dashboards, activeDashboardId: 'd1' }],
    activeWorkspaceId: 'ws1'
  }
}

describe('useRecycleBin — capturing a removal', () => {
  beforeEach(() => {
    archiveWidget.mockClear()
    mockedSnapshot.mockReset()
    mockedRestore.mockReset()
    mockedGetRecord.mockReset()
    mockedSnapshot.mockResolvedValue(null)
    mockedRestore.mockResolvedValue(undefined)
    mockedGetRecord.mockResolvedValue(undefined)
  })

  it('snapshots the record before the library deletes it, and an undo brings the data back', async () => {
    mockedSnapshot.mockResolvedValue(snap('w-keep'))
    const bin = useRecycleBin()

    await bin.recycleAndArchive({ id: 'w-keep', title: 'Keep' })

    // Order is the whole point: archiveWidget hard-deletes, so a snapshot taken
    // after it would capture nothing.
    expect(mockedSnapshot.mock.invocationCallOrder[0]!)
      .toBeLessThan(archiveWidget.mock.invocationCallOrder[0]!)
    expect(archiveWidget).toHaveBeenCalledWith({ id: 'w-keep', title: 'Keep' })

    await bin.restoreMissingRecords(layoutWith(['w-keep']))
    expect(mockedRestore).toHaveBeenCalledTimes(1)
    expect(mockedRestore.mock.calls[0]![0].state).toEqual({ counter: 1 })
    expect(mockedRestore.mock.calls[0]![0].data).toEqual([{ widgetId: 'w-keep', key: 'todo:a', value: { text: 'Keep', done: false }, updatedAt: 1 }])
  })

  it('waits for the durability barrier before capturing and never archives a failed barrier', async () => {
    let finish!: () => void
    const unregister = registerWidgetDataFlush('w-drain', () => new Promise<void>(resolve => { finish = resolve }))
    try {
      const removal = useRecycleBin().recycleAndArchive({ id: 'w-drain', title: 'Drain' })
      expect(mockedSnapshot).not.toHaveBeenCalled()
      finish()
      await removal
      expect(mockedSnapshot).toHaveBeenCalledWith('w-drain')
    } finally { unregister() }
    const stop = registerWidgetDataFlush('w-failed-drain', async () => { throw new Error('Local commit failed') })
    try {
      archiveWidget.mockClear()
      await expect(useRecycleBin().recycleAndArchive({ id: 'w-failed-drain', title: 'Failed' })).rejects.toThrow('Local commit failed')
      expect(archiveWidget).not.toHaveBeenCalled()
    } finally { stop() }
  })

  it('forgets the removed widget ephemeral state and the log buckets of its cascaded links', async () => {
    const view = useWidgetView()
    const logs = useLinkLogs()
    view.set('w-eph', 'prompt')
    logs.append('link-1', { level: 'log', message: 'hi', time: Date.now() })
    logs.append('link-2', { level: 'log', message: 'ho', time: Date.now() })
    // A link belonging to a different widget must survive the removal.
    logs.append('link-other', { level: 'log', message: 'stay', time: Date.now() })
    mockedSnapshot.mockResolvedValue(snap('w-eph', ['link-1', 'link-2']))

    await useRecycleBin().recycleAndArchive({ id: 'w-eph', title: 'Ephemeral' })

    expect(view.get('w-eph')).toBe('ui')
    expect(view.views.value['w-eph']).toBeUndefined()
    expect(logs.get('link-1')).toEqual([])
    expect(logs.get('link-2')).toEqual([])
    expect(logs.get('link-other')).toHaveLength(1)
  })

  it('still archives when there is nothing to snapshot', async () => {
    mockedSnapshot.mockResolvedValue(null)
    await useRecycleBin().recycleAndArchive({ id: 'w-empty', title: 'Empty' })
    expect(archiveWidget).toHaveBeenCalledTimes(1)

    // Nothing was binned, so an undo has nothing to recreate for it.
    await useRecycleBin().restoreMissingRecords(layoutWith(['w-empty']))
    expect(mockedRestore).not.toHaveBeenCalled()
  })

  it('archives even when the snapshot throws — recycling is best-effort, removal is not', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    mockedSnapshot.mockRejectedValue(new Error('idb exploded'))

    await expect(useRecycleBin().recycleAndArchive({ id: 'w-boom', title: 'Boom' })).resolves.toBeUndefined()
    expect(archiveWidget).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })
})

const account = ref<{ sub: string } | null>(null)
beforeEach(() => {
  // Bind after Nuxt's auth plugin boot; changing an unbound fixture ref would
  // never exercise the real account-scoped recycle snapshot checks.
  setSyncSession({} as SupabaseClient, account)
  setStorageMode('local')
})
afterEach(() => { account.value = null })

describe('useRecycleBin — restoring a layout', () => {
  beforeEach(() => {
    archiveWidget.mockClear()
    mockedSnapshot.mockReset()
    mockedRestore.mockReset()
    mockedGetRecord.mockReset()
    mockedSnapshot.mockResolvedValue(null)
    mockedRestore.mockResolvedValue(undefined)
    mockedGetRecord.mockResolvedValue(undefined)
  })

  it('waits for an in-flight removal before restoring — the fast-undo race', async () => {
    // Remove, then hit undo before the snapshot has even landed in the bin. Without
    // the await the undo finds an empty bin and the box comes back blank.
    let release!: (v: RecycledWidget) => void
    mockedSnapshot.mockReturnValue(new Promise<RecycledWidget>((r) => { release = r }))

    const bin = useRecycleBin()
    const removal = bin.recycleAndArchive({ id: 'w-race', title: 'Race' })

    let restoreDone = false
    const undo = bin.restoreMissingRecords(layoutWith(['w-race'])).then(() => { restoreDone = true })
    // A full task tick: without the in-flight await, restoreMissingRecords would
    // already have finished here against an empty bin.
    await new Promise((r) => setTimeout(r, 0))
    expect(restoreDone).toBe(false)

    release(snap('w-race'))
    await removal
    await undo

    expect(restoreDone).toBe(true)
    expect(mockedRestore).toHaveBeenCalledTimes(1)
    expect(mockedRestore.mock.calls[0]![0].record.widgetId).toBe('w-race')
  })

  it('never overwrites a record that still exists', async () => {
    mockedSnapshot.mockResolvedValue(snap('w-alive'))
    const bin = useRecycleBin()
    await bin.recycleAndArchive({ id: 'w-alive', title: 'Alive' })

    mockedGetRecord.mockResolvedValue(snap('w-alive').record)
    await bin.restoreMissingRecords(layoutWith(['w-alive']))
    expect(mockedRestore).not.toHaveBeenCalled()
  })

  it('cannot restore another account’s recycle snapshot or continue after A → B → A', async () => {
    account.value = { sub: 'owner-a' }
    mockedSnapshot.mockResolvedValue(snap('w-private-bin'))
    const bin = useRecycleBin()
    await bin.recycleAndArchive({ id: 'w-private-bin', title: 'Private' })
    account.value = { sub: 'owner-b' }
    await bin.restoreMissingRecords(layoutWith(['w-private-bin']))
    expect(mockedRestore).not.toHaveBeenCalled()
    account.value = { sub: 'owner-a' }
    let finish!: (value: undefined) => void
    mockedGetRecord.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const restore = bin.restoreMissingRecords(layoutWith(['w-private-bin']))
    const rejected = expect(restore).rejects.toThrow('account or storage mode changed')
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
    account.value = { sub: 'owner-b' }
    account.value = { sub: 'owner-a' }
    finish(undefined)
    await rejected
    expect(mockedRestore).not.toHaveBeenCalled()
  })

  it('restores each widget once, however many screens mention it', async () => {
    mockedSnapshot.mockResolvedValue(snap('w-dup'))
    const bin = useRecycleBin()
    await bin.recycleAndArchive({ id: 'w-dup', title: 'Dup' })

    await bin.restoreMissingRecords(layoutWith(['w-dup'], { twice: true }))
    expect(mockedRestore).toHaveBeenCalledTimes(1)
  })

  it('only touches widgets the restored layout actually brings back', async () => {
    const bin = useRecycleBin()
    mockedSnapshot.mockResolvedValue(snap('w-in'))
    await bin.recycleAndArchive({ id: 'w-in', title: 'In' })
    mockedSnapshot.mockResolvedValue(snap('w-out'))
    await bin.recycleAndArchive({ id: 'w-out', title: 'Out' })

    await bin.restoreMissingRecords(layoutWith(['w-in']))
    expect(mockedRestore).toHaveBeenCalledTimes(1)
    expect(mockedRestore.mock.calls[0]![0].record.widgetId).toBe('w-in')
  })

  it('one failed restore does not abandon the rest of the layout', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const bin = useRecycleBin()
    for (const id of ['w-bad', 'w-good']) {
      mockedSnapshot.mockResolvedValue(snap(id))
      await bin.recycleAndArchive({ id, title: id })
    }
    mockedRestore.mockImplementation(async (s: RecycledWidget) => {
      if (s.record.widgetId === 'w-bad') throw new Error('write failed')
    })

    await bin.restoreMissingRecords(layoutWith(['w-bad', 'w-good']))

    expect(mockedRestore).toHaveBeenCalledTimes(2)
    expect(mockedRestore.mock.calls.map((c) => c[0].record.widgetId)).toEqual(['w-bad', 'w-good'])
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })

  it('does nothing when the layout mentions no recycled widget', async () => {
    await useRecycleBin().restoreMissingRecords(layoutWith(['never-removed']))
    expect(mockedRestore).not.toHaveBeenCalled()
    expect(mockedGetRecord).not.toHaveBeenCalled()
  })

  // Runs last on purpose: it deliberately overflows the module-level bin.
  it('is bounded — overflowing the bin evicts the oldest removals', async () => {
    const bin = useRecycleBin()
    for (let i = 0; i < 101; i++) {
      mockedSnapshot.mockResolvedValue(snap(`cap-${i}`))
      await bin.recycleAndArchive({ id: `cap-${i}`, title: `cap-${i}` })
    }
    mockedRestore.mockClear()

    // 101 removals against a cap of 100: the first one is gone, the last is not.
    await bin.restoreMissingRecords(layoutWith(['cap-0', 'cap-100']))
    expect(mockedRestore.mock.calls.map((c) => c[0].record.widgetId)).toEqual(['cap-100'])
  })
})
