// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { sectionLibraryCards } from '~/composables/library/useLibraryCardCanvas'
import type { LibraryEntry } from '~/widgets/db'

const card = (id: string, draft = false) => ({ key: id, entry: { id, versions: draft ? [] : [{ id: 'v' }] } as unknown as LibraryEntry })
const isDraft = (e: LibraryEntry) => !e.versions.length
const labels = { drafts: 'Drafts', recent: 'Recent', all: 'All widgets' }
const headers = (items: ReturnType<typeof sectionLibraryCards>) => items.filter(i => i.kind === 'header').map(i => (i as { label: string }).label)

describe('sectionLibraryCards', () => {
  it('heads the plain view with drafts, the six most recent, then the rest', () => {
    const cards = [card('d', true), ...Array.from({ length: 8 }, (_, i) => card(`w${i}`))]
    const items = sectionLibraryCards(cards, { plain: true, isDraft, labels })
    expect(headers(items)).toEqual(['Drafts', 'Recent', 'All widgets'])
    expect(items.filter(i => i.kind === 'card')).toHaveLength(9)
  })

  it('stays one flat list off the plain view or with few cards', () => {
    const cards = Array.from({ length: 8 }, (_, i) => card(`w${i}`))
    expect(headers(sectionLibraryCards(cards, { plain: false, isDraft, labels }))).toEqual([])
    expect(headers(sectionLibraryCards(cards.slice(0, 4), { plain: true, isDraft, labels }))).toEqual([])
  })
})
