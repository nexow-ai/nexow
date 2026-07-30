// @vitest-environment node
import { describe, it, expect } from 'vitest'
import type { WidgetVersion } from '~/widgets/db'
import { feedWidgetArtifact, libraryInputFromArtifact } from '~/utils/community/widgetArtifact'
import { publishableHistory } from '~/widgets/history'
import { newLineage, resolveCommitLineage } from '~/widgets/lineage'
import type { WidgetArtifact } from '~/types/profileFeed'

// THE CHAIN, end to end: alice builds a widget, publishes it; bob adds it from the
// community, changes it — which forks it — and republishes; carol adds bob's copy.
//
// What must hold at every hop: the record of who made what survives, the widget stays
// traceable to its inception, a fork is visible as a fork and takes a new id, and no
// prompt ever crosses the wire.

let ids = 0
const mint = () => `id-${++ids}`

function commit(
  record: { versions: WidgetVersion[]; lineage?: ReturnType<typeof newLineage> },
  input: { code: string; prompt: string; author: string; at: number }
) {
  const version: WidgetVersion = {
    id: mint(),
    prompt: input.prompt,
    code: input.code,
    createdAt: input.at,
    provenance: {
      origin: 'ai',
      authorId: `${input.author}-id`,
      authorUsername: input.author,
      codeHash: `hash-of:${input.code}`
    }
  }
  const lineage = resolveCommitLineage(record, version, mint)
  return { versions: [...record.versions, version], lineage }
}

/** Publish → the wire → add. Returns the record the adder's device would write. */
function roundTrip(
  source: { title: string; versions: WidgetVersion[]; lineage?: ReturnType<typeof newLineage>; ancestry?: ReturnType<typeof publishableHistory> }
) {
  const artifact: WidgetArtifact = {
    kind: 'widget',
    title: source.title,
    activeVersionId: source.versions[source.versions.length - 1]!.id,
    versions: source.versions,
    ...(source.lineage ? { lineage: source.lineage } : {}),
    history: publishableHistory(source.ancestry, source.versions)
  }
  const published = feedWidgetArtifact(artifact)!
  const wire = JSON.parse(JSON.stringify(published)) as WidgetArtifact
  return { wire, imported: libraryInputFromArtifact(wire) }
}

describe('widget traceability across users', () => {
  it('keeps the whole chain: alice → bob (fork) → carol', () => {
    ids = 0

    // ── alice builds it ──
    let alice = { versions: [] as WidgetVersion[], lineage: undefined as ReturnType<typeof newLineage> | undefined }
    alice = commit(alice, { code: 'v1', prompt: 'alice private 1', author: 'alice', at: 10 })
    alice = commit(alice, { code: 'v2', prompt: 'alice private 2', author: 'alice', at: 20 })
    const aliceLineage = alice.lineage!.id
    expect(alice.lineage!.originAuthorUsername).toBe('alice')
    // Two commits by one person is not a fork.
    expect(alice.versions.some((v) => v.provenance?.fork)).toBe(false)

    // ── bob adds it from the community ──
    const toBob = roundTrip({ title: 'Chart', versions: alice.versions, lineage: alice.lineage })
    expect(JSON.stringify(toBob.wire)).not.toContain('alice private')

    let bob = {
      versions: toBob.imported.versions,
      lineage: toBob.imported.lineage,
      ancestry: toBob.imported.ancestry
    }
    // The copy IS alice's widget: same identity, and her earlier commit survives as
    // an attributable ancestor even though its code did not travel.
    expect(bob.lineage!.id).toBe(aliceLineage)
    expect(bob.ancestry!.map((c) => c.authorUsername)).toEqual(['alice'])
    expect(bob.versions[0]!.provenance?.authorUsername).toBe('alice')

    // ── bob changes it: this forks ──
    const forked = commit(bob, { code: 'v3', prompt: 'bob private 1', author: 'bob', at: 30 })
    bob = { ...bob, versions: forked.versions, lineage: forked.lineage }
    const bobLineage = bob.lineage!.id

    expect(bobLineage).not.toBe(aliceLineage)
    expect(bob.lineage!.forkedFrom).toMatchObject({ lineageId: aliceLineage, authorUsername: 'bob' })
    // Inception still points at alice — a fork inherits the chain, it does not erase it.
    expect(bob.lineage!.originAuthorUsername).toBe('alice')
    expect(bob.versions[bob.versions.length - 1]!.provenance?.fork).toBe(true)

    // A second commit by bob is ordinary work on what is now his widget.
    const again = commit(bob, { code: 'v4', prompt: 'bob private 2', author: 'bob', at: 40 })
    expect(again.lineage.id).toBe(bobLineage)
    expect(again.versions[again.versions.length - 1]!.provenance?.fork).toBeUndefined()
    bob = { ...bob, versions: again.versions, lineage: again.lineage }

    // ── carol adds bob's copy ──
    const toCarol = roundTrip({
      title: 'Chart',
      versions: bob.versions,
      lineage: bob.lineage,
      ancestry: bob.ancestry
    })
    const carol = toCarol.imported

    // Carol holds BOB's lineage (she added his fork), and can still see the fork
    // edge back to alice's.
    expect(carol.lineage!.id).toBe(bobLineage)
    expect(carol.lineage!.forkedFrom?.lineageId).toBe(aliceLineage)
    expect(carol.lineage!.originAuthorUsername).toBe('alice')

    // Everyone who ever committed is still named, in order, with the fork marked.
    const wholeRecord = [...(carol.ancestry ?? []), ...carol.versions.map((v) => v.provenance!)]
    expect(wholeRecord.map((c) => c.authorUsername)).toEqual(['alice', 'alice', 'bob', 'bob'])
    expect(wholeRecord.filter((c) => c.fork)).toHaveLength(1)

    // Nobody's prompts travelled, at any hop.
    const wire = JSON.stringify(toCarol.wire)
    expect(wire).not.toContain('alice private')
    expect(wire).not.toContain('bob private')
  })

  it('a widget nobody has published yet still has an identity to publish', () => {
    ids = 0
    const built = commit({ versions: [] }, { code: 'v1', prompt: 'p', author: 'alice', at: 10 })
    expect(built.lineage.id).toBeTruthy()
    expect(built.lineage.createdAt).toBe(10)
  })

  // Signed-out / privacy-mode work has nobody to attribute to. It must still be
  // traceable as an object, and must never accumulate fork noise.
  it('handles unattributed local work without forking it', () => {
    ids = 0
    const anon = (record: { versions: WidgetVersion[]; lineage?: ReturnType<typeof newLineage> }, at: number) => {
      const version: WidgetVersion = {
        id: mint(),
        prompt: 'p',
        code: `c${at}`,
        createdAt: at,
        provenance: { origin: 'ai', codeHash: `h${at}` }
      }
      return { versions: [...record.versions, version], lineage: resolveCommitLineage(record, version, mint) }
    }
    let record = anon({ versions: [] }, 10)
    const first = record.lineage.id
    record = anon(record, 20)
    expect(record.lineage.id).toBe(first)
    expect(record.versions.some((v) => v.provenance?.fork)).toBe(false)
  })
})
