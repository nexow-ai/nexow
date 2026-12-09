// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { sectionLibraryCards } from '~/composables/library/useLibraryCardCanvas'
import type { LibraryEntry } from '~/widgets/db'

const card = (id: string, draft = false) => ({ key: id, entry: { id, versions: draft ? [] : [{ id: 'v' }] } as unknown as LibraryEntry })
const isDraft = (e: LibraryEntry) => !e.versions.length
const labels = { drafts: 'Drafts', recent: 'Recent', all: 'All widgets', closed: 'Recently closed' }
const headers = (items: ReturnType<typeof sectionLibraryCards>) => items.filter(i => i.kind === 'header').map(i => (i as { label: string }).label)

describe('sectionLibraryCards', () => {
  it('heads the plain view with drafts, the six most recent, then the rest', () => {
    const cards = [card('d', true), ...Array.from({ length: 8 }, (_, i) => card(`w${i}`))]
    const items = sectionLibraryCards(cards, { plain: true, isDraft, labels })
    expect(headers(items)).toEqual(['Drafts', 'Recent', 'All widgets'])
    expect(items.filter(i => i.kind === 'card')).toHaveLength(9)
  })

  it('keeps widgets closed off a screen out of Recent, in a section of their own', () => {
    const closed = (id: string) => ({ key: id, entry: { id, versions: [{ id: 'v' }], resumeSource: true } as unknown as LibraryEntry })
    const cards = [closed('c1'), closed('c2'), ...Array.from({ length: 7 }, (_, i) => card(`w${i}`))]
    const items = sectionLibraryCards(cards, { plain: true, isDraft, labels })
    expect(headers(items)).toEqual(['Recent', 'All widgets', 'Recently closed'])
    const recent = items.slice(1, 7).map(i => i.key)
    expect(recent).not.toContain('c1')
  })

  it('stays one flat list off the plain view or with few cards', () => {
    const cards = Array.from({ length: 8 }, (_, i) => card(`w${i}`))
    expect(headers(sectionLibraryCards(cards, { plain: false, isDraft, labels }))).toEqual([])
    expect(headers(sectionLibraryCards(cards.slice(0, 4), { plain: true, isDraft, labels }))).toEqual([])
  })
})
