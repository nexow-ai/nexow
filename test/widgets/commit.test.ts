// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { WidgetChatMessage, WidgetVersion } from '~/widgets/db'
import { hashWidgetCode } from '~/widgets/db/codeHash'
import { commitIdOf, deriveCommitId, isCommitId, publicCommitIdOf, shortCommitId } from '~/widgets/commitId'
import { activeCommitNumber, chatWithCommitIds, cloneVersionsForCopy, commitNumbers, lineageOfVersion, remapChatVersions, stampCommit } from '~/widgets/commit'
import { newLineage, resolveCommitLineage, type WidgetLineage } from '~/widgets/lineage'
import { publishableHistory } from '~/widgets/history'

// A commit id has to mean the same commit on every copy of a widget — the version id
// cannot, because every copy path re-mints it. These pin the derivation, the numbering
// (unique within a lineage, continued by forks), and the fork point (the version the
// change was BUILT ON, not the newest one).

let seq = 0
const mint = () => `id-${++seq}`

function v(id: string, createdAt: number, over: Partial<WidgetVersion> = {}): WidgetVersion {
  return {
    id,
    prompt: '',
    code: `export function render() { return ${createdAt} }`,
    createdAt,
    ...over,
    provenance: { origin: 'ai', authorId: 'alice', authorUsername: 'alice', ...over.provenance }
  }
}

/** Commit `next` onto `record` the way a storage driver does. */
function commit(record: { versions: WidgetVersion[]; lineage?: WidgetLineage }, next: WidgetVersion) {
  const lineage = resolveCommitLineage(record.versions.length || record.lineage ? record : undefined, next, mint)
  return { versions: [...record.versions, next], lineage }
}

describe('commit ids', () => {
  it('derives `<codeHash>-<createdAt hex>` and validates the alphabet', () => {
    expect(deriveCommitId('ABCDEF0123456789', 255)).toBe('abcdef0123456789-ff')
    expect(isCommitId('abcdef0123456789-ff')).toBe(true)
    expect(isCommitId('<script>')).toBe(false)
    expect(shortCommitId('abcdef0123456789-ff')).toBe('abcdef0')
  })

  it('derives the same id for a phone-written version with no stamps at all', () => {
    const bare: WidgetVersion = { id: 'x', prompt: '', code: 'a', createdAt: 16 }
    expect(commitIdOf(bare)).toBe(`${hashWidgetCode('a')}-10`)
  })

  it('agrees between a local version and the history entry published from it', () => {
    const local = v('a', 1000, { provenance: { origin: 'ai', codeHash: 'h1' } })
    const [published] = publishableHistory([], [local])
    expect(publicCommitIdOf(published!)).toBe(commitIdOf(local))
    expect(publicCommitIdOf({ createdAt: 1000, codeHash: 'h1' })).toBe(commitIdOf(local))
  })

  it('survives a copy: ids are re-minted, commit ids and the tree are not', () => {
    const a = v('a', 10, { provenance: { origin: 'ai', codeHash: 'aaaaaaaaaaaaaaaa' } })
    const b = v('b', 20, { parentId: 'a', provenance: { origin: 'ai', codeHash: 'bbbbbbbbbbbbbbbb', parentCommitId: commitIdOf(a) } })
    // Published versions travel without `parentId`: only the commit edge survives.
    const published = [a, { ...b, parentId: undefined }]
    const { versions } = cloneVersionsForCopy(published, mint)
    expect(versions.map((x) => x.id)).not.toContain('a')
    expect(versions.map(commitIdOf)).toEqual([commitIdOf(a), commitIdOf(b)])
    expect(versions[1]!.parentId).toBe(versions[0]!.id)
    expect(versions[0]!.provenance?.commitId).toBe(commitIdOf(a))
  })
})

describe('numbering', () => {
  it('counts 0, 1, 2 on a linear history (the old ordinals, unchanged)', () => {
    let r = commit({ versions: [] }, v('a', 1))
    r = commit(r, v('b', 2, { parentId: 'a' }))
    r = commit(r, v('c', 3, { parentId: 'b' }))
    expect(r.versions.map((x) => x.provenance?.n)).toEqual([0, 1, 2])
    expect(r.versions[2]!.provenance?.parentCommitId).toBe(commitIdOf(r.versions[1]!))
  })

  it('gives an owner branching from an old version the next free number, and records the edge', () => {
    let r = commit({ versions: [] }, v('a', 1))
    r = commit(r, v('b', 2, { parentId: 'a' }))
    r = commit(r, v('c', 3, { parentId: 'b' }))
    r = commit(r, v('d', 4, { parentId: 'a' }))
    const d = r.versions[3]!
    expect(d.provenance?.n).toBe(3)
    expect(d.provenance?.parentCommitId).toBe(commitIdOf(r.versions[0]!))
    expect(d.provenance?.fork).toBeUndefined()
  })

  it('reads stamped numbers back through commitNumbers', () => {
    let r = commit({ versions: [] }, v('a', 1))
    r = commit(r, v('b', 2, { parentId: 'a' }))
    const numbers = commitNumbers(r)
    expect(r.versions.map((x) => numbers.get(commitIdOf(x)))).toEqual([0, 1])
  })

  // What a publish dialog labels the picture with: the RUNNING version's rail number,
  // not the newest one's.
  it('names the active version by its rail number, falling back to the newest', () => {
    let r = commit({ versions: [] }, v('a', 1))
    r = commit(r, v('b', 2, { parentId: 'a' }))
    r = commit(r, v('c', 3, { parentId: 'b' }))
    expect(activeCommitNumber({ ...r, activeVersionId: 'b' })).toBe(1)
    expect(activeCommitNumber({ ...r, activeVersionId: null })).toBe(2)
    expect(activeCommitNumber({ versions: [], activeVersionId: null })).toBeNull()
  })
})

describe('forks', () => {
  function aliceWidget() {
    let r = commit({ versions: [] }, v('a0', 1))
    for (let i = 1; i <= 5; i++) r = commit(r, v(`a${i}`, 1 + i, { parentId: `a${i - 1}` }))
    return r
  }

  it('forks AT the version the change was built on, not the newest one', () => {
    const alice = aliceWidget()
    const edit = v('b0', 100, { parentId: 'a2', provenance: { origin: 'ai', authorId: 'bob', authorUsername: 'bob' } })
    const forked = commit(alice, edit)
    expect(forked.lineage.id).not.toBe(alice.lineage.id)
    expect(forked.lineage.forkedFrom?.lineageId).toBe(alice.lineage.id)
    expect(forked.lineage.forkedFrom?.atCommitId).toBe(commitIdOf(alice.versions[2]!))
    expect(forked.lineage.forkedFrom?.atVersion).toBe(2)
    expect(edit.provenance?.fork).toBe(true)
    // @bob's first change to v2 is v3 of his fork, and it lives in his lineage.
    expect(edit.provenance?.n).toBe(3)
    expect(edit.provenance?.lineageId).toBe(forked.lineage.id)
    expect(edit.provenance?.parentCommitId).toBe(commitIdOf(alice.versions[2]!))
  })

  it('continues the fork\'s own numbering after the first change', () => {
    const alice = aliceWidget()
    let r = commit(alice, v('b0', 100, { parentId: 'a2', provenance: { origin: 'ai', authorId: 'bob' } }))
    r = commit(r, v('b1', 101, { parentId: 'b0', provenance: { origin: 'ai', authorId: 'bob' } }))
    expect(r.versions.at(-1)!.provenance?.n).toBe(4)
    expect(r.versions.at(-1)!.provenance?.fork).toBeUndefined()
  })

  it('attributes older, unstamped versions to the lineage they were inherited from', () => {
    const lineage = { ...newLineage('mine', 0), forkedFrom: { lineageId: 'theirs', atVersion: 2, at: 50 } }
    expect(lineageOfVersion({ createdAt: 10 }, lineage)).toBe('theirs')
    expect(lineageOfVersion({ createdAt: 60 }, lineage)).toBe('mine')
    expect(lineageOfVersion({ createdAt: 10, provenance: { origin: 'ai', lineageId: 'x' } }, lineage)).toBe('x')
  })

  it('does not fork the owner\'s own widget, wherever they branch from', () => {
    const alice = aliceWidget()
    const own = commit(alice, v('a6', 200, { parentId: 'a1' }))
    expect(own.lineage.id).toBe(alice.lineage.id)
  })
})

describe('chat links', () => {
  it('re-points a copied thread\'s build links through commit ids', () => {
    const source = [v('a', 10), v('b', 20, { parentId: 'a' })]
    const { versions: copy } = cloneVersionsForCopy(source, mint)
    const chat: WidgetChatMessage[] = [
      { id: 'm1', role: 'assistant', content: 'built', versionId: 'b' },
      { id: 'm2', role: 'assistant', content: 'gone', versionId: 'zzz' }
    ]
    const out = remapChatVersions(chat, source, copy)
    expect(out[0]!.versionId).toBe(copy[1]!.id)
    expect(out[0]!.commitId).toBe(commitIdOf(source[1]!))
    expect(out[1]!.versionId).toBeUndefined()
  })

  it('uses a commit id the turn travelled with (a published thread)', () => {
    const source = [v('a', 10)]
    const { versions: copy } = cloneVersionsForCopy(source, mint)
    const published = chatWithCommitIds([{ id: 'm', role: 'assistant', content: 'x', versionId: 'a' }], source)
    // The publisher's version id means nothing here; the commit id does.
    const out = remapChatVersions([{ ...published[0]!, versionId: 'authors-own-id' }], [], copy)
    expect(out[0]!.versionId).toBe(copy[0]!.id)
  })
})

describe('stampCommit', () => {
  it('stamps the first commit as v0 with no parent', () => {
    const first = v('a', 5)
    stampCommit(undefined, first, 'L')
    expect(first.provenance).toMatchObject({ n: 0, lineageId: 'L', commitId: commitIdOf(first) })
    expect(first.provenance?.parentCommitId).toBeUndefined()
  })
})
