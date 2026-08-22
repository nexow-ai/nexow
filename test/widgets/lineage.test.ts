// @vitest-environment node
import { describe, it, expect } from 'vitest'
import type { WidgetVersion } from '~/widgets/db'
import {
  adoptedLineage,
  copiedLineage,
  forkedLineage,
  isForkingCommit,
  lineageContributors,
  lineageOwner,
  newLineage,
  parseLineage,
  resolveCommitLineage,
  shortLineageId,
  type WidgetLineage
} from '~/widgets/lineage'

// Lineage is the identity a widget keeps across every copy, install and fork.
// `widgetId` is re-minted on each copy, so without this nothing links a widget on
// one person's canvas to the same widget on anyone else's.

function version(over: Partial<WidgetVersion> & { author?: string } = {}): WidgetVersion {
  const { author, ...rest } = over
  return {
    id: rest.id ?? 'v1',
    prompt: rest.prompt ?? 'p',
    code: rest.code ?? 'c',
    createdAt: rest.createdAt ?? 1_000,
    ...rest,
    provenance: rest.provenance ?? {
      origin: 'ai',
      codeHash: rest.id ?? 'h1',
      ...(author ? { authorId: author, authorUsername: author } : {})
    }
  }
}

describe('widget lineage', () => {
  it('starts a lineage stamped with its creator', () => {
    const l = newLineage('lin-1', 5, { authorId: 'alice', authorUsername: 'alice' })
    expect(l).toMatchObject({ id: 'lin-1', createdAt: 5, originAuthorId: 'alice' })
  })

  // A copy is the SAME widget somewhere else. Re-minting the id here is what used to
  // make an installed widget untraceable to the thing it was installed from.
  it('preserves id, inception and origin author across a copy', () => {
    const source = newLineage('lin-1', 5, { authorId: 'alice', authorUsername: 'alice' })
    const copy = copiedLineage(source, { source: 'marketplace', at: 900, authorUsername: 'alice' })

    expect(copy.id).toBe('lin-1')
    expect(copy.createdAt).toBe(5)
    expect(copy.originAuthorId).toBe('alice')
    expect(copy.installedFrom).toMatchObject({ source: 'marketplace', at: 900 })
  })

  it('gives a fork a new id that remembers where it split off', () => {
    const parent = newLineage('lin-1', 5, { authorId: 'alice', authorUsername: 'alice' })
    const fork = forkedLineage(parent, 'lin-2', 900, { authorId: 'bob', authorUsername: 'bob' }, {
      atVersion: 3,
      atCodeHash: 'hash-3'
    })

    expect(fork.id).toBe('lin-2')
    // Inception and the original creator survive the fork — that is the chain.
    expect(fork.createdAt).toBe(5)
    expect(fork.originAuthorUsername).toBe('alice')
    expect(fork.forkedFrom).toMatchObject({
      lineageId: 'lin-1',
      atVersion: 3,
      atCodeHash: 'hash-3',
      authorId: 'bob'
    })
    // How the parent reached bob is the parent's business, not the fork's.
    expect(fork.installedFrom).toBeUndefined()
  })

  it('drops installedFrom when forking a copy', () => {
    const installed = copiedLineage(newLineage('lin-1', 5, { authorId: 'alice' }), {
      source: 'community',
      at: 900
    })
    const fork = forkedLineage(installed, 'lin-2', 950, { authorId: 'bob' }, { atVersion: 1 })
    expect(fork.installedFrom).toBeUndefined()
  })

  describe('fork detection', () => {
    const alicesWidget: WidgetLineage = newLineage('lin-1', 5, { authorId: 'alice', authorUsername: 'alice' })

    it('forks when someone else commits to your widget', () => {
      expect(isForkingCommit(alicesWidget, [version({ author: 'alice' })], { authorId: 'bob' })).toBe(true)
    })

    it('does not fork when the owner commits to their own widget', () => {
      expect(isForkingCommit(alicesWidget, [version({ author: 'alice' })], { authorId: 'alice' })).toBe(false)
    })

    // The imported commits stay in history forever. A test that only looked at THEM
    // would re-fork on every commit bob ever makes, minting a new widget id each time.
    it('forks exactly once — bob owns the fork afterwards', () => {
      const fork = forkedLineage(alicesWidget, 'lin-2', 900, { authorId: 'bob' }, { atVersion: 1 })
      const history = [version({ id: 'v1', author: 'alice' }), version({ id: 'v2', author: 'bob' })]
      expect(isForkingCommit(fork, history, { authorId: 'bob' })).toBe(false)
      // …but it forks again for a THIRD person.
      expect(isForkingCommit(fork, history, { authorId: 'carol' })).toBe(true)
    })

    it('never forks on the first commit of an empty widget', () => {
      expect(isForkingCommit(undefined, [], { authorId: 'bob' })).toBe(false)
    })

    // Signed-out / privacy-mode work has nobody to attribute to and nowhere to
    // publish, so it must not accumulate fork noise.
    it('never forks for an unattributed commit', () => {
      expect(isForkingCommit(alicesWidget, [version({ author: 'alice' })], {})).toBe(false)
    })

    // Pre-lineage records still have per-version stamps to go on.
    it('falls back to the version stamps when there is no lineage', () => {
      expect(isForkingCommit(undefined, [version({ author: 'alice' })], { authorId: 'bob' })).toBe(true)
      expect(isForkingCommit(undefined, [version({ author: 'alice' })], { authorId: 'alice' })).toBe(false)
    })

    it('names the current owner: the forker, else the originator', () => {
      expect(lineageOwner(alicesWidget)).toBe('alice')
      expect(lineageOwner(forkedLineage(alicesWidget, 'lin-2', 9, { authorId: 'bob' }, { atVersion: 1 }))).toBe('bob')
      expect(lineageOwner(undefined)).toBeUndefined()
    })
  })

  describe('resolveCommitLineage', () => {
    let n = 0
    const mint = () => `minted-${++n}`

    it('starts a lineage for the very first commit', () => {
      n = 0
      const v = version({ author: 'alice', createdAt: 42 })
      const lineage = resolveCommitLineage(undefined, v, mint)
      expect(lineage).toMatchObject({ id: 'minted-1', createdAt: 42, originAuthorId: 'alice' })
      expect(v.provenance?.fork).toBeUndefined()
    })

    it('marks the version AND re-mints the id when the commit forks', () => {
      n = 0
      const existing = {
        versions: [version({ id: 'v1', author: 'alice', provenance: { origin: 'ai' as const, authorId: 'alice', codeHash: 'hash-1' } })],
        lineage: newLineage('lin-1', 5, { authorId: 'alice', authorUsername: 'alice' })
      }
      const v = version({ id: 'v2', author: 'bob', createdAt: 900 })
      const lineage = resolveCommitLineage(existing, v, mint)

      // The fork point has to be legible from the VERSION too: that is what travels
      // when this copy is itself published.
      expect(v.provenance?.fork).toBe(true)
      expect(lineage.id).toBe('minted-1')
      expect(lineage.forkedFrom).toMatchObject({ lineageId: 'lin-1', atVersion: 0, atCodeHash: 'hash-1' })
    })

    // Every widget chatted with before its first build already HAS a record (the
    // thread is persisted from the first message), so `existing` is present with an
    // empty version list. Adopting from those zero versions gave the widget an
    // anonymous identity on the most common path in the app.
    it('stamps the first commit on a chatted-with-but-never-built widget', () => {
      n = 0
      const lineage = resolveCommitLineage(
        { versions: [] },
        version({ author: 'alice', createdAt: 77 }),
        mint
      )
      expect(lineage).toMatchObject({
        createdAt: 77,
        originAuthorId: 'alice',
        originAuthorUsername: 'alice'
      })
    })

    it('leaves the lineage alone for an ordinary commit', () => {
      const existing = {
        versions: [version({ author: 'alice' })],
        lineage: newLineage('lin-1', 5, { authorId: 'alice' })
      }
      const v = version({ id: 'v2', author: 'alice' })
      expect(resolveCommitLineage(existing, v, mint).id).toBe('lin-1')
      expect(v.provenance?.fork).toBeUndefined()
    })

    // Records written before lineage existed must not be handed a blank identity:
    // their history is right there in the versions.
    it('adopts a lineage for a pre-lineage record from its oldest commit', () => {
      const l = adoptedLineage('lin-x', [version({ createdAt: 111, author: 'alice' })], 999)
      expect(l).toMatchObject({ id: 'lin-x', createdAt: 111, originAuthorUsername: 'alice' })
    })
  })

  describe('contributors', () => {
    it('lists everyone who committed, oldest first, with their commit counts', () => {
      const versions = [
        version({ id: 'v1', author: 'alice' }),
        version({ id: 'v2', author: 'alice' }),
        version({ id: 'v3', author: 'bob' })
      ]
      expect(lineageContributors(versions)).toEqual([
        { authorId: 'alice', authorUsername: 'alice', versions: 2 },
        { authorId: 'bob', authorUsername: 'bob', versions: 1 }
      ])
    })

    // The originator belongs on the list even when their commits were pruned out of
    // this copy — otherwise a heavily-iterated fork erases the person who started it.
    it('keeps the originator even with no surviving commits of theirs', () => {
      const lineage = newLineage('lin-1', 5, { authorId: 'alice', authorUsername: 'alice' })
      const contributors = lineageContributors([version({ id: 'v9', author: 'bob' })], lineage)
      expect(contributors.map((c) => c.authorUsername)).toEqual(['alice', 'bob'])
      expect(contributors[0]!.versions).toBe(0)
    })

    it('ignores commits with nobody to attribute to', () => {
      expect(lineageContributors([version({ id: 'v1' })])).toEqual([])
    })
  })

  describe('parseLineage', () => {
    it('accepts a well-formed published lineage', () => {
      const parsed = parseLineage({
        id: 'lin-1',
        createdAt: 5,
        originAuthorUsername: 'alice',
        forkedFrom: { lineageId: 'lin-0', atVersion: 2, at: 9, authorUsername: 'bob' }
      })
      expect(parsed).toMatchObject({ id: 'lin-1', createdAt: 5, originAuthorUsername: 'alice' })
      expect(parsed?.forkedFrom).toMatchObject({ lineageId: 'lin-0', atVersion: 2 })
    })

    // Wrong provenance is worse than absent provenance, so a payload without a usable
    // id is dropped whole rather than patched into something plausible.
    it('rejects a lineage with no usable id', () => {
      expect(parseLineage({ createdAt: 5 })).toBeUndefined()
      expect(parseLineage({ id: '   ' })).toBeUndefined()
      expect(parseLineage('lin-1')).toBeUndefined()
      expect(parseLineage(null)).toBeUndefined()
    })

    it('drops a fork edge that names no parent lineage', () => {
      expect(parseLineage({ id: 'lin-1', forkedFrom: { atVersion: 2 } })?.forkedFrom).toBeUndefined()
    })

    // How the PUBLISHER's copy reached them says nothing about how this copy reached
    // here, and this copy is about to record that itself.
    it('never adopts the publisher installedFrom', () => {
      const parsed = parseLineage({ id: 'lin-1', installedFrom: { source: 'marketplace', at: 1 } })
      expect(parsed?.installedFrom).toBeUndefined()
    })
  })

  it('shortens a lineage id the same way commits are shortened', () => {
    expect(shortLineageId('3f9a2c14-88b0-4d6e-9a11-7c2e5b0d1234')).toBe('3f9a2c1')
  })
})
