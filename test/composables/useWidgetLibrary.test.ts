import { describe, it, expect, vi, beforeEach } from 'vitest'
import { useWidgetLibrary } from '~/composables/library/useWidgetLibrary'

// Control the IndexedDB library layer so the composable's state logic is tested
// deterministically without a real DB.
const db = vi.hoisted(() => ({
  entries: [] as Array<{ id: string; title: string; versions: unknown[]; activeVersionId: string | null; updatedAt: number }>,
  records: {} as Record<string, { versions: { id: string; code: string }[]; activeVersionId: string | null }>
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
  getWidgetRecord: vi.fn(async (id: string) => db.records[id]),
  deleteWidgetRecord: vi.fn(async () => {}),
  copyThumbnail: vi.fn(async () => {})
}))

import { deleteWidgetRecord, saveToLibrary } from '~/widgets/db'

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
    // Re-saving identical code does not duplicate.
    await saveWidgetToLibrary('w1', 'Saved')
    expect(saveToLibrary).toHaveBeenCalledTimes(1)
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
