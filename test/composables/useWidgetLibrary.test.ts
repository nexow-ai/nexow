import { describe, it, expect, vi, beforeEach } from 'vitest'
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
    /** Folded in by a dedupe rather than discarded — see mergeLibraryEntryHistory. */
    chat?: { id: string; role: string; content: string }[]
  }>,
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
  }),
  getWidgetRecord: vi.fn(async (id: string) => db.records[id]),
  deleteWidgetRecord: vi.fn(async () => {}),
  copyThumbnail: vi.fn(async () => {})
}))

import { deleteWidgetRecord, mergeLibraryEntryHistory, saveToLibrary } from '~/widgets/db'

describe('useWidgetLibrary', () => {
  beforeEach(() => {
    db.entries = []
    db.records = {}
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
    expect(deleteWidgetRecord).toHaveBeenCalledWith('w-chat')
  })

  it('archiveWidget snapshots then deletes the record; empty widgets are just deleted', async () => {
    db.records['w2'] = { versions: [{ id: 'v1', code: 'C' }], activeVersionId: 'v1' }
    const { archiveWidget } = useWidgetLibrary()
    await archiveWidget({ id: 'w2', title: 'Gone' })
    expect(saveToLibrary).toHaveBeenCalledTimes(1)
    expect(deleteWidgetRecord).toHaveBeenCalledWith('w2')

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
    expect(deleteWidgetRecord).toHaveBeenCalledWith('draft')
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

  it('renameLibrary and removeFromLibrary update both the DB and reactive state', async () => {
    const { library, loadLibrary, renameLibrary, removeFromLibrary } = useWidgetLibrary()
    db.entries = [{ id: 'x', title: 'Old', versions: [], activeVersionId: null, updatedAt: 1 }]
    await loadLibrary()
    await renameLibrary('x', 'New')
    expect(library.value.find((e) => e.id === 'x')?.title).toBe('New')
    await removeFromLibrary('x')
    expect(library.value.some((e) => e.id === 'x')).toBe(false)
  })
})
