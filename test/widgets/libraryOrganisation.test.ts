// The rules that decide what the Library shows and what its cleanup may delete. The
// cleanup is the only path that deletes in bulk, so its rule is tested on the cases
// where deleting would lose something: an organised entry, a draft, a copy whose
// version the newer card no longer holds, and a closed instance's private data.
import { describe, it, expect } from 'vitest'
import { libraryCards, redundantLibraryCopies, savedVersionKeys } from '~/widgets/libraryOrganisation'
import { applyLibraryOrganisation, applyLibraryRefresh } from '~/widgets/db/libraryMerge'
import type { LibraryEntry } from '~/widgets/db'

const LIN = { id: 'lin-1', createdAt: 1 }

function v(id: string, code = id, createdAt = 1) {
  return { id, code, prompt: id, createdAt }
}

function e(over: Partial<LibraryEntry> & { id: string }): LibraryEntry {
  return {
    title: 'W',
    versions: [v('v1')],
    activeVersionId: 'v1',
    createdAt: 1,
    updatedAt: 1,
    lineage: LIN,
    ...over
  } as LibraryEntry
}

describe('libraryCards', () => {
  it('shows one card per widget, the newest entry, with the rest folded under it', () => {
    const cards = libraryCards([e({ id: 'old', updatedAt: 1 }), e({ id: 'new', updatedAt: 2 })])
    expect(cards).toHaveLength(1)
    expect(cards[0]!.entry.id).toBe('new')
    expect(cards[0]!.olderCopies.map((c) => c.id)).toEqual(['old'])
  })

  it('never folds away what the owner organised', () => {
    const cards = libraryCards([
      e({ id: 'new', updatedAt: 5 }),
      e({ id: 'fav', updatedAt: 4, favorite: true }),
      e({ id: 'filed', updatedAt: 3, folderIds: ['f'] }),
      e({ id: 'pin', updatedAt: 2, pinned: true }),
      e({ id: 'old', updatedAt: 1 })
    ])
    expect(cards.map((c) => c.entry.id).sort()).toEqual(['fav', 'filed', 'new', 'pin'])
    expect(cards.find((c) => c.entry.id === 'new')!.olderCopies.map((c) => c.id)).toEqual(['old'])
  })

  it('keeps entries without a lineage apart', () => {
    expect(libraryCards([e({ id: 'a', lineage: undefined }), e({ id: 'b', lineage: undefined })])).toHaveLength(2)
  })
})

describe('redundantLibraryCopies', () => {
  it('offers an old copy whose version the newer card still holds', () => {
    const list = [
      e({ id: 'new', updatedAt: 2, versions: [v('v1'), v('v2')], activeVersionId: 'v2' }),
      e({ id: 'old', updatedAt: 1, versions: [v('v1')], activeVersionId: 'v1' })
    ]
    expect(redundantLibraryCopies(list).map((x) => x.id)).toEqual(['old'])
  })

  it('matches by commit when the copy re-minted its version ids', () => {
    const list = [
      e({ id: 'new', updatedAt: 2, versions: [v('a1', 'SAME', 10), v('a2', 'MORE', 11)], activeVersionId: 'a2' }),
      e({ id: 'old', updatedAt: 1, versions: [v('b1', 'SAME', 10)], activeVersionId: 'b1' })
    ]
    expect(redundantLibraryCopies(list).map((x) => x.id)).toEqual(['old'])
  })

  it('keeps a copy whose version the newer card no longer holds', () => {
    const list = [
      e({ id: 'new', updatedAt: 2, versions: [v('v9', 'NINE')], activeVersionId: 'v9' }),
      e({ id: 'old', updatedAt: 1, versions: [v('v1', 'ONE')], activeVersionId: 'v1' })
    ]
    expect(redundantLibraryCopies(list)).toEqual([])
  })

  it('never offers an organised entry, a draft or the newest card', () => {
    const list = [
      e({ id: 'new', updatedAt: 9, versions: [v('v1'), v('v2')], activeVersionId: 'v2' }),
      e({ id: 'fav', updatedAt: 3, favorite: true }),
      e({ id: 'filed', updatedAt: 2, folderIds: ['f'] }),
      e({ id: 'pin', updatedAt: 2, pinned: true }),
      e({ id: 'draft', updatedAt: 1, versions: [], activeVersionId: null, chat: [{ id: 'm', role: 'user', content: 'hi' }] as LibraryEntry['chat'] })
    ]
    expect(redundantLibraryCopies(list)).toEqual([])
  })

  // A closed instance's archive carries ITS private data and resume link; another
  // instance of the same widget (same lineage, other source) cannot stand in for it.
  it('keeps a closed instance archive unless a newer card of that same instance resumes it', () => {
    const closed = e({ id: 'closed', updatedAt: 1, sourceWidgetId: 'w-a', resumeSource: true })
    const otherInstance = e({ id: 'other', updatedAt: 2, sourceWidgetId: 'w-b', resumeSource: true, versions: [v('v1'), v('v2')], activeVersionId: 'v2' })
    expect(redundantLibraryCopies([closed, otherInstance])).toEqual([])

    const sameInstanceNoResume = e({ id: 'snap', updatedAt: 2, sourceWidgetId: 'w-a', versions: [v('v1'), v('v2')], activeVersionId: 'v2' })
    expect(redundantLibraryCopies([closed, sameInstanceNoResume])).toEqual([])

    const sameInstance = e({ id: 'live', updatedAt: 2, sourceWidgetId: 'w-a', resumeSource: true, versions: [v('v1'), v('v2')], activeVersionId: 'v2' })
    expect(redundantLibraryCopies([closed, sameInstance]).map((x) => x.id)).toEqual(['closed'])
  })
})

describe('savedVersionKeys', () => {
  it('names the versions already saved as cards of their own', () => {
    const keys = savedVersionKeys([e({ id: 'pin', pinned: true }), e({ id: 'plain', versions: [v('v7')], activeVersionId: 'v7' })])
    expect(keys.size).toBe(1)
  })
})

describe('applyLibraryRefresh', () => {
  it('takes the widget\'s history and name but keeps the owner\'s organisation', () => {
    const before = e({ id: 'x', favorite: true, folderIds: ['f'], updatedAt: 1, title: 'Old' })
    const after = applyLibraryRefresh(before, { title: 'New', versions: [v('v1'), v('v2')], activeVersionId: 'v2' })
    expect(after).toMatchObject({ title: 'New', activeVersionId: 'v2', favorite: true, folderIds: ['f'] })
    expect(after.versions).toHaveLength(2)
    expect(after.updatedAt).toBeGreaterThan(1)
  })

  it('keeps a category the author confirmed', () => {
    const before = e({ id: 'x', meta: { description: '', category: 'trading', tags: [], categoryByAuthor: true } })
    const after = applyLibraryRefresh(before, { versions: [v('v1')], activeVersionId: 'v1', meta: { description: 'd', category: 'other', tags: [] } })
    expect(after.meta).toMatchObject({ category: 'trading', categoryByAuthor: true, description: 'd' })
  })
})

describe('applyLibraryOrganisation', () => {
  it('sets and clears without bumping updatedAt (organising is not editing)', () => {
    const base = e({ id: 'x', updatedAt: 42 })
    const starred = applyLibraryOrganisation(base, { favorite: true, folderIds: ['a', 'a', 'b'] })!
    expect(starred).toMatchObject({ favorite: true, folderIds: ['a', 'b'], updatedAt: 42 })
    const cleared = applyLibraryOrganisation(starred, { favorite: false, folderIds: [] })!
    expect(cleared.favorite).toBeUndefined()
    expect(cleared.folderIds).toBeUndefined()
  })

  it('returns null when nothing changes', () => {
    expect(applyLibraryOrganisation(e({ id: 'x', favorite: true }), { favorite: true })).toBeNull()
  })
})
