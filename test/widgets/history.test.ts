// @vitest-environment node
import { describe, it, expect } from 'vitest'
import type { WidgetVersion } from '~/widgets/db'
import {
  ancestryAfterPrune,
  ancestryForInstall,
  MAX_PUBLIC_HISTORY,
  nextOrdinal,
  parsePublicHistory,
  publishableHistory,
  toPublicCommit,
  versionOrdinals,
  type PublicCommit
} from '~/widgets/history'

// The public commit record is what lets an installed widget show its whole past.
// It carries WHO/WHEN/WHICH-CODE and nothing the author would not want published:
// no prompt, no token spend, no historical code bodies.

function version(over: Partial<WidgetVersion> = {}): WidgetVersion {
  return {
    id: over.id ?? 'v1',
    prompt: over.prompt ?? 'make me a chart',
    code: over.code ?? 'export function render() {}',
    createdAt: over.createdAt ?? 1_000,
    usage: over.usage,
    provenance: over.provenance ?? { origin: 'ai', codeHash: 'hash-1', authorUsername: 'alice' }
  }
}

describe('public commit history', () => {
  it('projects a version to metadata only — no prompt, code or spend', () => {
    const commit = toPublicCommit(version({
      prompt: 'my private prompt',
      code: 'secret',
      usage: { inputTokens: 100, outputTokens: 50, cacheReadTokens: 0, cacheWriteTokens: 0 },
      provenance: { origin: 'ai', codeHash: 'hash-1', authorId: 'alice', authorUsername: 'alice', model: 'claude', mode: 'private' }
    }))

    expect(commit).toEqual({
      createdAt: 1_000,
      origin: 'ai',
      // The commit's id travels: `<codeHash>-<createdAt hex>` (see ~/widgets/commitId).
      id: 'hash-1-3e8',
      codeHash: 'hash-1',
      authorId: 'alice',
      authorUsername: 'alice',
      model: 'claude'
    })
    expect(JSON.stringify(commit)).not.toContain('my private prompt')
    expect(JSON.stringify(commit)).not.toContain('secret')
    // `mode` (own key vs platform credits) is the author's business.
    expect(JSON.stringify(commit)).not.toContain('private')
  })

  it('joins inherited commits and local ones into one chronological record', () => {
    const ancestry: PublicCommit[] = [
      { createdAt: 10, origin: 'ai', codeHash: 'h1', authorUsername: 'alice' },
      { createdAt: 20, origin: 'ai', codeHash: 'h2', authorUsername: 'alice' }
    ]
    const local = [version({ createdAt: 30, provenance: { origin: 'ai', codeHash: 'h3', authorUsername: 'bob', fork: true } })]

    const published = publishableHistory(ancestry, local)
    expect(published.map((c) => c.codeHash)).toEqual(['h1', 'h2', 'h3'])
    expect(published.map((c) => c.authorUsername)).toEqual(['alice', 'alice', 'bob'])
    expect(published[2]!.fork).toBe(true)
  })

  // A copy's ancestry already describes the commit its own version was materialised
  // from; without dedup, republishing would show every early commit twice.
  it('dedupes by content hash across the seam', () => {
    const ancestry: PublicCommit[] = [{ createdAt: 10, origin: 'ai', codeHash: 'h1', authorUsername: 'alice' }]
    const local = [version({ createdAt: 10, provenance: { origin: 'import', codeHash: 'h1' } })]
    expect(publishableHistory(ancestry, local)).toHaveLength(1)
  })

  it('keeps BOTH ENDS when the record is over the cap', () => {
    const ancestry: PublicCommit[] = Array.from({ length: MAX_PUBLIC_HISTORY + 50 }, (_, i) => ({
      createdAt: i + 1,
      origin: 'ai' as const,
      codeHash: `h${i}`
    }))
    const published = publishableHistory(ancestry, [])
    expect(published).toHaveLength(MAX_PUBLIC_HISTORY)
    // Inception is the part nobody else can reconstruct.
    expect(published[0]!.codeHash).toBe('h0')
    // …and the most recent commit survives too: it is what the local versions attach
    // to, so dropping it is what used to slide their numbering out of true.
    expect(published.at(-1)!.codeHash).toBe(`h${MAX_PUBLIC_HISTORY + 49}`)
  })

  it('counts from 0, and honours a travelled ordinal that is strictly ahead', () => {
    expect(nextOrdinal(-1)).toBe(0)
    expect(nextOrdinal(0)).toBe(1)
    expect(nextOrdinal(0, 0)).toBe(1)
    expect(nextOrdinal(5, 244)).toBe(244)
  })

  it('numbers commits since inception, and the numbers survive the cap', () => {
    const ancestry: PublicCommit[] = Array.from({ length: MAX_PUBLIC_HISTORY + 45 }, (_, i) => ({
      createdAt: i + 1,
      origin: 'ai' as const,
      codeHash: `h${i}`
    }))
    const published = publishableHistory(ancestry, [])
    expect(published[0]!.n).toBe(0)
    // The last commit knows it is the 245th (n = 244) even though only 200 travelled —
    // this is the whole point: position in the surviving list is no longer the ordinal.
    expect(published.at(-1)!.n).toBe(MAX_PUBLIC_HISTORY + 44)
    expect(published.at(-1)!.n).not.toBe(published.length)
  })

  it('does not renumber commits that already carry an ordinal', () => {
    // What an installed copy holds: ancestors trimmed in the middle upstream, then its
    // own local version. The gap must stay a gap.
    const ancestry: PublicCommit[] = [
      { createdAt: 1, origin: 'ai', codeHash: 'a', n: 1 },
      { createdAt: 2, origin: 'ai', codeHash: 'b', n: 244 }
    ]
    const published = publishableHistory(ancestry, [
      version({ id: 'local', createdAt: 3, provenance: { origin: 'ai', codeHash: 'c' } })
    ])
    expect(published.map((c) => c.n)).toEqual([1, 244, 245])
  })

  it('ignores a malformed ordinal rather than believing it', () => {
    const parsed = parsePublicHistory([
      { createdAt: 1, origin: 'ai', n: 0 },
      { createdAt: 2, origin: 'ai', n: -4 },
      { createdAt: 3, origin: 'ai', n: 2.5 },
      { createdAt: 4, origin: 'ai', n: 7 }
    ])
    expect(parsed.map((c) => c.n)).toEqual([0, undefined, undefined, 7])
  })

  describe('ancestryForInstall', () => {
    it('excludes commits that arrived as real local versions', () => {
      const published: PublicCommit[] = [
        { createdAt: 10, origin: 'ai', codeHash: 'h1' },
        { createdAt: 20, origin: 'ai', codeHash: 'h2' }
      ]
      // A materialized version keeps the published createdAt, so it is the same commit.
      const materialized = [version({ createdAt: 20, provenance: { origin: 'import', codeHash: 'h2' } })]
      expect(ancestryForInstall(published, materialized).map((c) => c.codeHash)).toEqual(['h1'])
    })

    it('matches by commit id, so a later commit that reproduced the same code is not hidden', () => {
      const published: PublicCommit[] = [{ createdAt: 20, origin: 'ai', codeHash: 'h2' }]
      const materialized = [version({ createdAt: 90, provenance: { origin: 'import', codeHash: 'h2' } })]
      expect(ancestryForInstall(published, materialized)).toHaveLength(1)
    })

    it('is empty when nothing was published', () => {
      expect(ancestryForInstall(undefined, [version()])).toEqual([])
    })
  })

  // Pruning is a storage decision (each version holds a full copy of the code) that
  // was silently also a history decision: a dropped version took its author with it,
  // so a contributor could be erased from a widget purely because its holder kept
  // iterating. Demoting keeps the commit even though the code is gone.
  describe('ancestryAfterPrune', () => {
    it('demotes dropped versions to ancestry instead of losing them', () => {
      const before = [
        version({ id: 'v1', createdAt: 10, provenance: { origin: 'ai', codeHash: 'h1', authorUsername: 'alice' } }),
        version({ id: 'v2', createdAt: 20, provenance: { origin: 'ai', codeHash: 'h2', authorUsername: 'bob' } }),
        version({ id: 'v3', createdAt: 30, provenance: { origin: 'ai', codeHash: 'h3', authorUsername: 'bob' } })
      ]
      const after = [before[0]!, before[2]!]

      const ancestry = ancestryAfterPrune(undefined, before, after)
      expect(ancestry.map((c) => c.codeHash)).toEqual(['h2'])
      expect(ancestry[0]!.authorUsername).toBe('bob')
    })

    it('leaves ancestry untouched when nothing was pruned', () => {
      const versions = [version({ id: 'v1' })]
      const existing: PublicCommit[] = [{ createdAt: 5, origin: 'ai', codeHash: 'h0' }]
      expect(ancestryAfterPrune(existing, versions, versions)).toEqual(existing)
    })

    it('merges with inherited ancestry, oldest first, without duplicating a commit', () => {
      const inherited: PublicCommit[] = [{ createdAt: 5, origin: 'ai', codeHash: 'h0', authorUsername: 'alice' }]
      const before = [
        version({ id: 'v1', createdAt: 10, provenance: { origin: 'ai', codeHash: 'h1' } }),
        // The same commit as the inherited one (same code, same time): demoted once.
        version({ id: 'v2', createdAt: 5, provenance: { origin: 'ai', codeHash: 'h0' } })
      ]
      const merged = ancestryAfterPrune(inherited, before, [before[0]!])
      expect(merged.map((c) => c.codeHash)).toEqual(['h0'])
    })

    it('keeps a revert: two commits that produced the same code are two commits', () => {
      const inherited: PublicCommit[] = [{ createdAt: 5, origin: 'ai', codeHash: 'h0', authorUsername: 'alice' }]
      const before = [
        version({ id: 'v1', createdAt: 10, provenance: { origin: 'ai', codeHash: 'h1' } }),
        version({ id: 'v2', createdAt: 20, provenance: { origin: 'ai', codeHash: 'h0' } })
      ]
      const merged = ancestryAfterPrune(inherited, before, [before[0]!])
      expect(merged.map((c) => c.createdAt)).toEqual([5, 20])
    })
  })

  describe('parsePublicHistory', () => {
    it('parses a well-formed record', () => {
      const parsed = parsePublicHistory([
        { createdAt: 10, origin: 'manual', codeHash: 'h1', authorUsername: 'alice', fork: true, model: 'claude' }
      ])
      expect(parsed).toEqual([
        { createdAt: 10, origin: 'manual', codeHash: 'h1', authorUsername: 'alice', fork: true, model: 'claude' }
      ])
    })

    // Published payloads are jsonb from the network: nothing is believed unchecked.
    it('drops entries with no usable timestamp, and defaults an unknown origin', () => {
      expect(parsePublicHistory([{ origin: 'ai' }, null, 'nope', { createdAt: Number.NaN }])).toEqual([])
      expect(parsePublicHistory([{ createdAt: 1, origin: 'nonsense' }])).toEqual([{ createdAt: 1, origin: 'ai' }])
    })

    it('ignores a non-array payload and caps a huge one', () => {
      expect(parsePublicHistory({ createdAt: 1 })).toEqual([])
      const huge = Array.from({ length: MAX_PUBLIC_HISTORY + 100 }, (_, i) => ({ createdAt: i + 1, origin: 'ai' }))
      expect(parsePublicHistory(huge)).toHaveLength(MAX_PUBLIC_HISTORY)
    })
  })

  // `v4` has to mean the same commit everywhere it is quoted — the rail, the editor's
  // "showing an older build" line, and the run prompt's buttons. They all number
  // through this, so they cannot drift apart.
  describe('versionOrdinals', () => {
    it('numbers local versions from zero, newest-first input', () => {
      const history = [version({ id: 'c', createdAt: 3 }), version({ id: 'b', createdAt: 2 }), version({ id: 'a', createdAt: 1 })]
      expect([...versionOrdinals(history)]).toEqual([['a', 0], ['b', 1], ['c', 2]])
    })

    it('continues after the inherited commits, in time order', () => {
      const ancestry: PublicCommit[] = [
        { createdAt: 20, origin: 'ai' },
        { createdAt: 10, origin: 'ai' }
      ]
      const history = [version({ id: 'b', createdAt: 40 }), version({ id: 'a', createdAt: 30 })]
      expect([...versionOrdinals(history, ancestry)]).toEqual([['a', 2], ['b', 3]])
    })

    // An ordinal that TRAVELLED with a capped history is authoritative: renumbering by
    // position would erase the gap the cap left and make two copies disagree about
    // which commit `v200` is.
    it('honours an ordinal carried on an inherited commit', () => {
      const ancestry: PublicCommit[] = [{ createdAt: 10, origin: 'ai', n: 200 }]
      const history = [version({ id: 'a', createdAt: 30 })]
      expect(versionOrdinals(history, ancestry).get('a')).toBe(201)
    })

    it('is empty for a widget with no local versions', () => {
      expect([...versionOrdinals([])]).toEqual([])
    })
  })
})
