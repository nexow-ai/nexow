// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { reactive } from 'vue'
import {
  addVersion,
  getActiveVersion,
  getWidgetRecord,
  updateVersionCode,
  setActiveVersion,
  deleteWidgetRecord,
  createWidgetRecord,
  saveVersionLogs,
  getVersionLogs,
  clearVersionLogs,
  saveToLibrary,
  getLibrary,
  renameLibraryEntry,
  deleteLibraryEntry,
  getWidgetState,
  setWidgetState,
  deleteWidgetState,
  saveGroupToLibrary,
  getGroupLibrary,
  renameGroupLibraryEntry,
  deleteGroupLibraryEntry,
  pruneVersions,
  listWidgetData,
  putWidgetDataItem,
  snapshotWidgetForRecycle,
  restoreWidgetFromRecycle,
  setWidgetChat,
  type WidgetChatMessage,
  type WidgetVersion
} from '~/widgets/db'
import { addLink, getLink, addLinkVersion } from '~/widgets/db/linkDb'

// Unique ids per test so the module's cached IndexedDB connection (which isn't
// reset between cases) never causes cross-test interference.
let n = 0
const wid = () => `w-${Date.now()}-${n++}`

describe('widgetDb — versions', () => {
  it('appends versions, makes the newest active, and reads it back', async () => {
    const id = wid()
    const v1 = await addVersion(id, { prompt: 'a', code: 'CODE_A' })
    const v2 = await addVersion(id, { prompt: 'b', code: 'CODE_B' })
    const rec = await getWidgetRecord(id)
    expect(rec?.versions.map((v) => v.id)).toEqual([v1.id, v2.id])
    expect(rec?.activeVersionId).toBe(v2.id)
    expect((await getActiveVersion(id))?.code).toBe('CODE_B')
  })

  it('updateVersionCode overwrites in place; setActiveVersion rolls back', async () => {
    const id = wid()
    const v1 = await addVersion(id, { prompt: 'a', code: 'A' })
    await addVersion(id, { prompt: 'b', code: 'B' })
    await updateVersionCode(id, v1.id, 'A2')
    await setActiveVersion(id, v1.id)
    expect((await getActiveVersion(id))?.code).toBe('A2')
  })

  it('deleteWidgetRecord removes the record', async () => {
    const id = wid()
    await addVersion(id, { prompt: 'a', code: 'A' })
    await deleteWidgetRecord(id)
    expect(await getWidgetRecord(id)).toBeUndefined()
  })

  it('createWidgetRecord clones versions with fresh ids', async () => {
    const srcId = wid()
    const v1 = await addVersion(srcId, { prompt: 'a', code: 'A' })
    const copyId = wid()
    await createWidgetRecord(copyId, [v1], v1.id)
    const copy = await getWidgetRecord(copyId)
    expect(copy?.versions[0]?.code).toBe('A')
    expect(copy?.versions[0]?.id).not.toBe(v1.id) // re-keyed
    expect(copy?.activeVersionId).toBe(copy?.versions[0]?.id)
  })

  it('caps stored history, keeping the active version AND the genesis version', async () => {
    const id = wid()
    let active = ''
    let genesis = ''
    for (let i = 0; i < 60; i++) {
      const v = await addVersion(id, { prompt: `p${i}`, code: `C${i}` })
      if (i === 0) genesis = v.id
      active = v.id
    }
    const rec = await getWidgetRecord(id)
    // `max` bounds the recent WINDOW; protected entries are additive because they cannot be
    // dropped without breaking restore. Here that is the 50 newest plus the genesis version.
    expect(rec!.versions.length).toBeLessThanOrEqual(51)
    expect(rec!.activeVersionId).toBe(active)
    // The active version survives the prune.
    expect(rec!.versions.some((v) => v.id === active)).toBe(true)
    // So does the FIRST one: pruning keeps a recent window, so the genesis version — the one
    // carrying the widget's origin provenance — used to be the first thing thrown away.
    expect(rec!.versions.some((v) => v.id === genesis)).toBe(true)
    expect(rec!.versions[0]!.id).toBe(genesis)
  })
})

describe('widgetDb — recycle snapshot/restore (#39 undo recovery)', () => {
  it('snapshots a widget + state + links, then restores them after a cascading delete', async () => {
    const id = wid()
    await addVersion(id, { prompt: 'p', code: 'CODE' })
    await setWidgetState(id, { sel: 'BTC' })
    const task = { widgetId: id, key: 'todo:keep', value: { text: 'My task', done: false }, updatedAt: 123 }
    await putWidgetDataItem(task)
    const link = await addLink({ sourceWidgetId: id, targetWidgetId: 'peer' })
    await addLinkVersion(link.id, { prompt: 'lp', code: 'LC' })

    const snap = await snapshotWidgetForRecycle(id)
    expect(snap).not.toBeNull()
    expect(snap!.record.versions[0]?.code).toBe('CODE')
    expect(snap!.state).toEqual({ sel: 'BTC' })
    expect(snap!.data).toEqual([task])
    expect((snap!.links as { id: string }[]).some((l) => l.id === link.id)).toBe(true)

    // Deleting the widget cascades away its state + links.
    await deleteWidgetRecord(id)
    expect(await getWidgetRecord(id)).toBeUndefined()
    expect(await getWidgetState(id)).toEqual({})
    expect(await listWidgetData(id)).toEqual([])
    expect(await getLink(link.id)).toBeUndefined()

    // Restoring the snapshot brings the record, state AND link back (what an undo does).
    await restoreWidgetFromRecycle(snap!)
    expect((await getWidgetRecord(id))?.versions[0]?.code).toBe('CODE')
    expect(await getWidgetState(id)).toEqual({ sel: 'BTC' })
    // Undo restores authored records as well as the settings blob.
    expect(await listWidgetData(id)).toEqual([task])
    expect((await getLink(link.id))?.sourceWidgetId).toBe(id)
  })

  it('returns null when the widget has no record', async () => {
    expect(await snapshotWidgetForRecycle(wid())).toBeNull()
  })
})

describe('widgetDb — pruneVersions', () => {
  const mk = (id: string, parentId?: string): WidgetVersion => ({ id, prompt: '', code: '', createdAt: 0, parentId })

  it('returns the input unchanged when within the cap', () => {
    const vs = [mk('a'), mk('b')]
    expect(pruneVersions(vs, 'b', 5)).toBe(vs)
  })

  it('keeps the most recent N plus the active version + its ancestors', () => {
    // chain: a <- b <- c, then many unrelated tail versions; active = c (old)
    const chain = [mk('a'), mk('b', 'a'), mk('c', 'b')]
    const tail = Array.from({ length: 10 }, (_, i) => mk(`t${i}`))
    const kept = pruneVersions([...chain, ...tail], 'c', 3)
    const ids = kept.map((v) => v.id)
    // active + full ancestor chain retained even though they're the oldest
    expect(ids).toEqual(expect.arrayContaining(['a', 'b', 'c']))
    // most-recent 3 tail entries retained
    expect(ids).toEqual(expect.arrayContaining(['t7', 't8', 't9']))
    // an old, non-ancestor tail entry is dropped
    expect(ids).not.toContain('t0')
  })

  it('re-points parentId links that would dangle after pruning', () => {
    // a <- b <- c, keep only c in the recent window; c's parent (b) is pruned, so
    // c.parentId should re-point to the nearest surviving ancestor (a) or undefined.
    const vs = [mk('a'), mk('b', 'a'), mk('c', 'b'), ...Array.from({ length: 5 }, (_, i) => mk(`t${i}`))]
    const kept = pruneVersions(vs, 't4', 2)
    for (const v of kept) {
      if (v.parentId) expect(kept.some((k) => k.id === v.parentId)).toBe(true)
    }
  })
})

describe('widgetDb — logs', () => {
  it('saves, limits, and clears per-version logs', async () => {
    const vId = `v-${Date.now()}-${n++}`
    const entries = Array.from({ length: 5 }, (_, i) => ({ level: 'log' as const, message: `m${i}`, time: i }))
    await saveVersionLogs(vId, entries)
    expect(await getVersionLogs(vId)).toHaveLength(5)
    // limit returns only the most recent N
    const recent = await getVersionLogs(vId, 2)
    expect(recent.map((e) => e.message)).toEqual(['m3', 'm4'])
    await clearVersionLogs(vId)
    expect(await getVersionLogs(vId)).toEqual([])
  })

  it('saves logs from a reactive Vue array as plain IndexedDB data', async () => {
    const vId = `v-${Date.now()}-${n++}`
    const entries = reactive([{ level: 'error' as const, message: 'bluewin failed', time: 1 }])

    await saveVersionLogs(vId, entries)

    expect(await getVersionLogs(vId)).toEqual([
      { level: 'error', message: 'bluewin failed', time: 1 }
    ])
  })
})

describe('widgetDb — chat', () => {
  it('saves reactive Vue chat messages as plain IndexedDB data', async () => {
    const id = wid()
    const messages = reactive([
      {
        id: 'm1',
        role: 'assistant',
        content: 'Built it.',
        actions: reactive([
          {
            kind: 'web-search',
            detail: 'widgets',
            done: true,
            results: reactive([{ title: 'Result', url: 'https://example.com' }])
          }
        ]),
        options: reactive(['Try a chart']),
        selectedOption: 'Try a chart',
        usage: reactive({ inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 }),
        durationMs: 1234,
        pending: false,
        retryable: false
      }
    ]) as unknown as WidgetChatMessage[]

    await setWidgetChat(id, messages)

    const chat = (await getWidgetRecord(id))?.chat
    expect(chat).toEqual([
      {
        id: 'm1',
        role: 'assistant',
        content: 'Built it.',
        actions: [
          {
            kind: 'web-search',
            detail: 'widgets',
            done: true,
            results: [{ title: 'Result', url: 'https://example.com' }]
          }
        ],
        options: ['Try a chart'],
        selectedOption: 'Try a chart',
        usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 },
        durationMs: 1234
      }
    ])
    expect(() => structuredClone(chat)).not.toThrow()
  })
})

describe('widgetDb — state', () => {
  it('returns {} when none, round-trips, and clears on widget delete', async () => {
    const id = wid()
    expect(await getWidgetState(id)).toEqual({})
    await setWidgetState(id, { symbol: 'BTCUSDT', tf: '1h' })
    expect(await getWidgetState(id)).toEqual({ symbol: 'BTCUSDT', tf: '1h' })
    // setWidgetState replaces (not merges).
    await setWidgetState(id, { symbol: 'ETHUSDT' })
    expect(await getWidgetState(id)).toEqual({ symbol: 'ETHUSDT' })
    await deleteWidgetState(id)
    expect(await getWidgetState(id)).toEqual({})
  })

  it('deleteWidgetRecord cascades to the widget state', async () => {
    const id = wid()
    await addVersion(id, { prompt: 'a', code: 'A' })
    await setWidgetState(id, { x: 1 })
    await deleteWidgetRecord(id)
    expect(await getWidgetState(id)).toEqual({})
  })
})

describe('widgetDb — library', () => {
  it('saves, lists, renames, and deletes entries', async () => {
    const v = { id: 'lv1', prompt: 'p', code: 'C', createdAt: 1 }
    const entry = await saveToLibrary({ title: 'My widget', versions: [v], activeVersionId: 'lv1' })
    const list = await getLibrary()
    expect(list.some((e) => e.id === entry.id && e.title === 'My widget')).toBe(true)

    await renameLibraryEntry(entry.id, 'Renamed')
    expect((await getLibrary()).find((e) => e.id === entry.id)?.title).toBe('Renamed')

    await deleteLibraryEntry(entry.id)
    expect((await getLibrary()).some((e) => e.id === entry.id)).toBe(false)
  })
})

describe('widgetDb — group library', () => {
  it('saves, lists, renames, and deletes group entries', async () => {
    const member = {
      title: 'M',
      versions: [{ id: 'gv1', prompt: 'p', code: 'C', createdAt: 1 }],
      activeVersionId: 'gv1',
      fx: 0,
      fy: 0,
      fw: 0.5,
      fh: 1
    }
    const entry = await saveGroupToLibrary({ title: 'My group', layout: 'group', members: [member] })
    const list = await getGroupLibrary()
    const found = list.find((e) => e.id === entry.id)
    expect(found?.title).toBe('My group')
    expect(found?.layout).toBe('group')
    expect(found?.members).toHaveLength(1)

    await renameGroupLibraryEntry(entry.id, 'Renamed group')
    expect((await getGroupLibrary()).find((e) => e.id === entry.id)?.title).toBe('Renamed group')

    await deleteGroupLibraryEntry(entry.id)
    expect((await getGroupLibrary()).some((e) => e.id === entry.id)).toBe(false)
  })
})
