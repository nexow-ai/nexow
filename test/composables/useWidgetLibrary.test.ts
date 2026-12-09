import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref } from 'vue'
import type { SupabaseClient } from '@supabase/supabase-js'
import { setSyncSession } from '~/sync/session'
import { setStorageMode } from '~/sync/mode'
import type { WidgetRuntimeData } from '~/widgets/db'
import { registerWidgetDataFlush } from '~/widgets/dataCollab/persistence'
import { useWidgetLibrary } from '~/composables/library/useWidgetLibrary'

// Control the IndexedDB library layer so the composable's state logic is tested
// deterministically without a real DB.
const db = vi.hoisted(() => ({
  entries: [] as Array<{
    id: string
    title: string
    versions: unknown[]
    activeVersionId: string | null
    updatedAt: number
    sourceWidgetId?: string
    runtimeData?: WidgetRuntimeData
    resumeSource?: true
    pinned?: true
    favorite?: true
    /** Folded in by a dedupe rather than discarded — see mergeLibraryEntryHistory. */
    chat?: { id: string; role: string; content: string }[]
  }>,
  state: {} as Record<string, Record<string, unknown>>,
  items: {} as Record<string, Array<{ widgetId: string; key: string; value: unknown; updatedAt: number }>>,
  records: {} as Record<string, { versions: { id: string; code: string }[]; activeVersionId: string | null; chat?: { id: string; role: string; content: string }[] }>
}))

vi.mock('~/widgets/db', () => ({
  getLibrary: vi.fn(async () => [...db.entries]),
  saveToLibrary: vi.fn(async (input: { title: string; versions: unknown[]; activeVersionId: string | null }) => {
    const entry = { id: `lib-${db.entries.length}`, updatedAt: 1, ...input }
    db.entries.push(entry)
    return entry
  }),
  renameLibraryEntry: vi.fn(async (id: string, title: string) => {
    const e = db.entries.find((x) => x.id === id)
    if (e) e.title = title
  }),
  deleteLibraryEntry: vi.fn(async (id: string) => {
    db.entries = db.entries.filter((x) => x.id !== id)
  }),
  // A dedupe MERGES into the matched entry rather than discarding what the caller
  // brought (0111-era fix): the entry filed after a build carries no conversation, so
  // returning it unchanged destroyed the thread of every widget being closed.
  mergeLibraryEntryHistory: vi.fn(async (id: string, patch: Record<string, unknown>) => {
    const e = db.entries.find((x) => x.id === id)
    if (!e) return
    if (Array.isArray(patch.chat) && patch.chat.length) e.chat = patch.chat
    if (patch.sourceWidgetId === e.sourceWidgetId && patch.runtimeData) e.runtimeData = patch.runtimeData as WidgetRuntimeData
    if (patch.sourceWidgetId === e.sourceWidgetId && patch.resumeSource) e.resumeSource = true
  }),
  // The LIVING card: a build of a widget that already has one refreshes it in place.
  refreshLibraryEntry: vi.fn(async (id: string, patch: { title?: string; versions: unknown[]; activeVersionId: string | null }) => {
    const e = db.entries.find((x) => x.id === id)
    if (!e) return
    e.versions = patch.versions
    e.activeVersionId = patch.activeVersionId
    if (patch.title) e.title = patch.title
    e.updatedAt += 1
  }),
  organizeLibraryEntry: vi.fn(async (id: string, patch: { favorite?: boolean; pinned?: boolean }) => {
    const e = db.entries.find((x) => x.id === id)
    if (!e) return
    if (patch.favorite !== undefined) { if (patch.favorite) e.favorite = true; else delete e.favorite }
    if (patch.pinned !== undefined) { if (patch.pinned) e.pinned = true; else delete e.pinned }
  }),
  getWidgetState: vi.fn(async (id: string) => db.state[id] ?? {}),
  listWidgetData: vi.fn(async (id: string) => db.items[id] ?? []),
  getWidgetRecord: vi.fn(async (id: string) => db.records[id]),
  deleteWidgetRecord: vi.fn(async () => {}),
  copyThumbnail: vi.fn(async () => {})
}))

import { deleteWidgetRecord, getWidgetState, mergeLibraryEntryHistory, refreshLibraryEntry, saveToLibrary } from '~/widgets/db'

const account = ref<{ sub: string } | null>({ sub: 'owner-a' })
afterEach(() => { account.value = { sub: 'owner-a' }; setStorageMode('local') })

describe('useWidgetLibrary', () => {
  beforeEach(() => {
    // Nuxt's auth plugin initializes after module evaluation; install this
    // test's reactive identity after that boot so account-transition assertions
    // exercise the same ref the production operation guard actually reads.
    setSyncSession({} as SupabaseClient, account)
    setStorageMode('local')
    db.entries = []
    db.records = {}
    db.state = {}
    db.items = {}
    vi.clearAllMocks()
  })

  it('loadLibrary mirrors the persisted entries into reactive state', async () => {
    db.entries = [{ id: 'a', title: 'A', versions: [], activeVersionId: null, updatedAt: 1 }]
    const { library, loadLibrary } = useWidgetLibrary()
    await loadLibrary()
    expect(library.value.map((e) => e.id)).toContain('a')
  })

  it('saveWidgetToLibrary snapshots a widget record (deduped) and refreshes', async () => {
    db.records['w1'] = { versions: [{ id: 'v1', code: 'CODE' }], activeVersionId: 'v1' }
    const { saveWidgetToLibrary, library } = useWidgetLibrary()
    await saveWidgetToLibrary('w1', 'Saved')
    expect(saveToLibrary).toHaveBeenCalledTimes(1)
    expect(library.value.some((e) => e.title === 'Saved')).toBe(true)
    // Re-saving identical code does not duplicate — it folds into what is there.
    await saveWidgetToLibrary('w1', 'Saved')
    expect(saveToLibrary).toHaveBeenCalledTimes(1)
    expect(mergeLibraryEntryHistory).toHaveBeenCalledTimes(1)
  })

  // THE conversation-loss bug. An entry is filed after every build with no chat on
  // it; closing the widget then deduped onto that entry and deleted the record, so
  // the only two copies of the thread went at once.
  it('folds a closing widget\'s conversation into the entry it dedupes onto', async () => {
    db.records['w-chat'] = {
      versions: [{ id: 'v1', code: 'SAME' }],
      activeVersionId: 'v1',
      chat: [{ id: 'm1', role: 'user', content: 'build me a chart' }]
    }
    const { saveWidgetToLibrary, archiveWidget } = useWidgetLibrary()
    // The post-build snapshot files the entry…
    await saveWidgetToLibrary('w-chat', 'Chart')
    // …and closing the widget archives onto it rather than past it.
    await archiveWidget({ id: 'w-chat', title: 'Chart' })

    expect(saveToLibrary).toHaveBeenCalledTimes(1)
    expect(mergeLibraryEntryHistory).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ chat: [{ id: 'm1', role: 'user', content: 'build me a chart' }] })
    )
    expect(db.entries[0]!.chat).toHaveLength(1)
    // Closing keeps the source record so offline edits from another device can
    // still sync; the library entry now resumes that original instance.
    expect(deleteWidgetRecord).not.toHaveBeenCalled()
    expect(db.entries[0]).toMatchObject({ resumeSource: true, sourceWidgetId: 'w-chat' })
  })

  it('archiveWidget snapshots and retains useful source records; empty widgets are deleted', async () => {
    db.records['w2'] = { versions: [{ id: 'v1', code: 'C' }], activeVersionId: 'v1' }
    const { archiveWidget } = useWidgetLibrary()
    await archiveWidget({ id: 'w2', title: 'Gone' })
    expect(saveToLibrary).toHaveBeenCalledTimes(1)
    expect(deleteWidgetRecord).not.toHaveBeenCalled()
    expect(db.entries[0]).toMatchObject({ resumeSource: true, sourceWidgetId: 'w2' })

    vi.clearAllMocks()
    db.records['empty'] = { versions: [], activeVersionId: null }
    await archiveWidget({ id: 'empty', title: 'Empty' })
    expect(saveToLibrary).not.toHaveBeenCalled()
    expect(deleteWidgetRecord).toHaveBeenCalledWith('empty')
  })

  // Regression: "empty" used to mean `!versions.length`, which predated `chat` on the
  // record. A widget closed mid-conversation fell straight through to the delete, and
  // in cloud mode that tombstone replicated — destroying the thread on every device.
  it('archiveWidget archives a version-less widget that still has a conversation', async () => {
    db.records['draft'] = {
      versions: [],
      activeVersionId: null,
      chat: [{ id: 'm1', role: 'user', content: 'a BTC chart please' }]
    }
    const { archiveWidget, library } = useWidgetLibrary()
    await archiveWidget({ id: 'draft', title: 'Untitled' })

    expect(saveToLibrary).toHaveBeenCalledTimes(1)
    expect(saveToLibrary).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Untitled',
        versions: [],
        chat: [{ id: 'm1', role: 'user', content: 'a BTC chart please' }]
      })
    )
    // Still removed from the canvas — but the conversation now lives in the library.
    // The archived draft resumes the retained source, including any later
    // mobile edits; closing no longer hard-deletes its conversation.
    expect(deleteWidgetRecord).not.toHaveBeenCalled()
    expect(library.value.some((e) => e.title === 'Untitled')).toBe(true)
  })

  // The dedupe key is the ACTIVE CODE, which is undefined for every draft. Matching on
  // it would make `undefined === undefined` collapse all drafts onto the first one, so
  // each subsequent archived conversation would be silently thrown away.
  it('archives each draft separately instead of deduping them onto one entry', async () => {
    const { archiveWidget, library } = useWidgetLibrary()
    db.records['d1'] = { versions: [], activeVersionId: null, chat: [{ id: 'm1', role: 'user', content: 'first' }] }
    db.records['d2'] = { versions: [], activeVersionId: null, chat: [{ id: 'm2', role: 'user', content: 'second' }] }

    await archiveWidget({ id: 'd1', title: 'Draft one' })
    await archiveWidget({ id: 'd2', title: 'Draft two' })

    expect(saveToLibrary).toHaveBeenCalledTimes(2)
    expect(library.value.map((e) => e.title).sort()).toEqual(['Draft one', 'Draft two'])
  })

  it('widgetIsDraft distinguishes an unbuilt conversation from a built widget', async () => {
    const { widgetIsDraft } = useWidgetLibrary()
    db.records['d'] = { versions: [], activeVersionId: null, chat: [{ id: 'm', role: 'user', content: 'hi' }] }
    db.records['built'] = { versions: [{ id: 'v1', code: 'C' }], activeVersionId: 'v1' }
    db.records['blank'] = { versions: [], activeVersionId: null }

    expect(await widgetIsDraft('d')).toBe(true)
    expect(await widgetIsDraft('built')).toBe(false)
    expect(await widgetIsDraft('blank')).toBe(false)
    expect(await widgetIsDraft('missing')).toBe(false)
  })

  // THE trail-of-cards bug: every build used to file a NEW entry (the dedupe only caught
  // unchanged code), so ten prompts on one widget were ten look-alike cards.
  it('refreshes the widget\'s one card in place on every new build', async () => {
    db.records.live = { versions: [{ id: 'v1', code: 'ONE' }], activeVersionId: 'v1' }
    const { saveWidgetToLibrary, library } = useWidgetLibrary()
    await saveWidgetToLibrary('live', 'Chart')

    db.records.live = { versions: [{ id: 'v1', code: 'ONE' }, { id: 'v2', code: 'TWO' }], activeVersionId: 'v2' }
    await saveWidgetToLibrary('live', 'Chart')
    db.records.live = { versions: [{ id: 'v1', code: 'ONE' }, { id: 'v2', code: 'TWO' }, { id: 'v3', code: 'THREE' }], activeVersionId: 'v3' }
    await saveWidgetToLibrary('live', 'Chart (renamed)')

    expect(saveToLibrary).toHaveBeenCalledTimes(1)
    expect(refreshLibraryEntry).toHaveBeenCalledTimes(2)
    expect(db.entries).toHaveLength(1)
    expect(db.entries[0]).toMatchObject({ activeVersionId: 'v3', title: 'Chart (renamed)' })
    expect(library.value).toHaveLength(1)
  })

  // A version the owner saved on purpose is frozen: no later build may overwrite it.
  it('never refreshes a pinned copy — the next build gets a card of its own', async () => {
    db.entries = [{ id: 'pin', title: 'Chart · v1', versions: [{ id: 'v1', code: 'ONE' }], activeVersionId: 'v1', updatedAt: 5, sourceWidgetId: 'live', pinned: true }]
    db.records.live = { versions: [{ id: 'v1', code: 'ONE' }, { id: 'v2', code: 'TWO' }], activeVersionId: 'v2' }
    const { saveWidgetToLibrary } = useWidgetLibrary()
    await saveWidgetToLibrary('live', 'Chart')

    expect(refreshLibraryEntry).not.toHaveBeenCalled()
    expect(saveToLibrary).toHaveBeenCalledTimes(1)
    expect(db.entries.find((e) => e.id === 'pin')).toMatchObject({ activeVersionId: 'v1', title: 'Chart · v1' })
  })

  it('pins a version as an independent copy holding that version and what came before', async () => {
    const { pinVersion } = useWidgetLibrary()
    const source = {
      id: 'src', title: 'Chart', createdAt: 1, updatedAt: 1, sourceWidgetId: 'live', resumeSource: true as const,
      versions: [{ id: 'v1', code: 'ONE', prompt: 'p1', createdAt: 1 }, { id: 'v2', code: 'TWO', prompt: 'p2', createdAt: 2 }, { id: 'v3', code: 'THREE', prompt: 'p3', createdAt: 3 }],
      activeVersionId: 'v3'
    }
    await pinVersion(source, 'v2', 'Chart · v2')

    expect(saveToLibrary).toHaveBeenCalledWith(expect.objectContaining({
      title: 'Chart · v2',
      activeVersionId: 'v2',
      pinned: true,
      versions: [expect.objectContaining({ id: 'v1' }), expect.objectContaining({ id: 'v2' })]
    }))
    // Independent: never resumes, never refreshed by the source widget's builds.
    const input = vi.mocked(saveToLibrary).mock.calls[0]![0] as Record<string, unknown>
    expect(input.sourceWidgetId).toBeUndefined()
    expect(input.resumeSource).toBeUndefined()
  })

  // "Guardar en la biblioteca" from the canvas: the widget's current version as a saved card.
  it('saves a canvas widget as a pinned copy of what it shows now', async () => {
    db.records.live = { versions: [{ id: 'v1', code: 'ONE' }, { id: 'v2', code: 'TWO' }], activeVersionId: 'v2' }
    const { saveCanvasWidget, library } = useWidgetLibrary()
    const result = await saveCanvasWidget('live', 'Chart')

    expect(result?.alreadySaved).toBe(false)
    expect(result?.entry).toMatchObject({ title: 'Chart', activeVersionId: 'v2', pinned: true })
    // The living card plus the saved copy, and only the copy is pinned.
    expect(library.value.filter((e) => e.pinned)).toHaveLength(1)
    expect(library.value.find((e) => e.sourceWidgetId === 'live' && !e.pinned)).toBeTruthy()
  })

  it('hands back the existing copy when that version is already saved', async () => {
    db.records.live = { versions: [{ id: 'v1', code: 'ONE' }], activeVersionId: 'v1' }
    const { saveCanvasWidget } = useWidgetLibrary()
    const first = await saveCanvasWidget('live', 'Chart')
    const second = await saveCanvasWidget('live', 'Chart')

    expect(second).toEqual({ entry: expect.objectContaining({ id: first!.entry.id }), alreadySaved: true })
    expect(db.entries.filter((e) => e.pinned)).toHaveLength(1)
  })

  it('saves nothing for a widget with no version yet', async () => {
    db.records.empty = { versions: [], activeVersionId: null }
    const { saveCanvasWidget } = useWidgetLibrary()

    expect(await saveCanvasWidget('empty', 'Blank')).toBeNull()
    expect(db.entries.some((e) => e.pinned)).toBe(false)
  })

  it('stars and keeps entries without touching their history', async () => {
    db.entries = [{ id: 'x', title: 'X', versions: [], activeVersionId: null, updatedAt: 7 }]
    const { loadLibrary, setFavorite, keepEntry, library } = useWidgetLibrary()
    await loadLibrary()
    await setFavorite('x', true)
    await keepEntry('x')

    expect(library.value[0]).toMatchObject({ favorite: true, pinned: true, updatedAt: 7 })
  })

  it('renameLibrary and removeFromLibrary update both the DB and reactive state', async () => {
    const { library, loadLibrary, renameLibrary, removeFromLibrary } = useWidgetLibrary()
    db.entries = [{ id: 'x', title: 'Old', versions: [], activeVersionId: null, updatedAt: 1 }]
    await loadLibrary()
    await renameLibrary('x', 'New')
    expect(library.value.find((e) => e.id === 'x')?.title).toBe('New')
    await removeFromLibrary('x')
    expect(library.value.some((e) => e.id === 'x')).toBe(false)
  })

  it('archives the latest private settings and items without merging same-code instances', async () => {
    const library = useWidgetLibrary()
    for (const id of ['one', 'two']) {
      db.records[id] = { versions: [{ id: 'version', code: 'SAME CODE' }], activeVersionId: 'version' }
      db.state[id] = { schemaVersion: 1, input: id, enabled: false, progress: 0 }
      db.items[id] = [{ widgetId: id, key: 'todo:stable', value: { text: id, done: false }, updatedAt: 123 }]
      await library.archiveWidget({ id, title: id })
    }
    expect(db.entries).toHaveLength(2)
    expect(db.entries.map(e => e.sourceWidgetId)).toEqual(['one', 'two'])
    expect(db.entries[0]!.runtimeData).toEqual({
      state: { schemaVersion: 1, input: 'one', enabled: false, progress: 0 },
      items: [{ key: 'todo:stable', value: { text: 'one', done: false }, updatedAt: 123 }]
    })
    db.state.one!.input = 'later edit'
    expect(db.entries[0]!.runtimeData!.state.input).toBe('one')
  })

  it('refreshes the same source archive including explicit resets and deleted tasks', async () => {
    db.records.same = { versions: [{ id: 'v', code: 'SAME' }], activeVersionId: 'v' }
    db.state.same = { input: 'old', enabled: true }
    db.items.same = [{ widgetId: 'same', key: 'todo:a', value: { text: 'old' }, updatedAt: 1 }]
    const library = useWidgetLibrary()
    await library.saveWidgetToLibrary('same', 'Same')
    db.state.same = { input: '', enabled: false }
    db.items.same = []
    await library.archiveWidget({ id: 'same', title: 'Same' })
    expect(db.entries).toHaveLength(1)
    expect(db.entries[0]!.runtimeData).toEqual({ state: { input: '', enabled: false }, items: [] })
  })

  it('drains in-flight input before taking the archive snapshot', async () => {
    db.records.pending = { versions: [{ id: 'v', code: 'CODE' }], activeVersionId: 'v' }
    db.state.pending = { text: 'before' }
    let finish!: () => void
    const unregister = registerWidgetDataFlush('pending', () => new Promise<void>(resolve => {
      finish = () => { db.state.pending = { text: 'last input' }; resolve() }
    }))
    try {
      const archive = useWidgetLibrary().archiveWidget({ id: 'pending', title: 'Pending' })
      expect(saveToLibrary).not.toHaveBeenCalled()
      expect(deleteWidgetRecord).not.toHaveBeenCalled()
      finish()
      await archive
      expect(db.entries[0]!.runtimeData!.state).toEqual({ text: 'last input' })
    } finally { unregister() }
  })

  it('does not delete a widget when its private data cannot be captured', async () => {
    db.records.failed = { versions: [{ id: 'v', code: 'CODE' }], activeVersionId: 'v' }
    vi.mocked(getWidgetState).mockRejectedValueOnce(new Error('Storage unavailable'))
    await expect(useWidgetLibrary().archiveWidget({ id: 'failed', title: 'Failed' })).rejects.toThrow('Storage unavailable')
    expect(saveToLibrary).not.toHaveBeenCalled()
    expect(deleteWidgetRecord).not.toHaveBeenCalled()
  })


  it.each(['account', 'storage'] as const)('rejects a delayed archive across an A → B → A %s transition', async (kind) => {
    db.records.delayed = { versions: [{ id: 'v', code: 'CODE' }], activeVersionId: 'v' }
    let finish!: (state: Record<string, unknown>) => void
    vi.mocked(getWidgetState).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const archive = useWidgetLibrary().archiveWidget({ id: 'delayed', title: 'Delayed' })
    const rejected = expect(archive).rejects.toThrow('account or storage mode changed')
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
    if (kind === 'account') {
      account.value = { sub: 'owner-b' }
      account.value = { sub: 'owner-a' }
    } else {
      setStorageMode('cloud')
      setStorageMode('local')
    }
    finish({ secret: 'owner-a data' })
    await rejected
    expect(saveToLibrary).not.toHaveBeenCalled()
    expect(deleteWidgetRecord).not.toHaveBeenCalled()
  })

})
