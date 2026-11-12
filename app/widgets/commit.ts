// WIDGET COMMITS — the version tree, stamped so it survives every copy.
//
// Each commit records three things beyond its code (see WidgetVersionProvenance):
//
//   commitId        its own name, identical on every copy (~/widgets/commitId);
//   parentCommitId  the commit it was built on — the TREE edge, which `parentId` cannot be
//                   once ids are re-minted on copy;
//   lineageId       the repo it was committed to (a widget, or a fork of one). A record's
//                   lineage is re-stamped when it forks, so without a per-commit stamp an
//                   inherited version and a new one look like the same author's work;
//   n               its number. Unique and increasing WITHIN a lineage (max + 1), so an
//                   owner's own rail reads v0, v1, v2… even when they branch from an older
//                   version; a fork continues from the number it split at, so @bob's first
//                   change to v3 of @alice's widget is v4 of his fork. Two forks can both
//                   have a v5 — the tree tells them apart by owner and commit id, the way
//                   two forks of a repository both have a 1.2.0.
//
// Pure — no I/O. Called from resolveCommitLineage, i.e. at the four commit sites (two client
// drivers, shared screens, server builds) without any of them changing.

import type { WidgetChatMessage, WidgetRecord, WidgetVersion } from '~/widgets/db'
import type { PublicCommit } from '~/widgets/history'
import type { WidgetLineage } from '~/widgets/lineage'
import { codeHashOf, commitIdOf, deriveCommitId, isCommitId, publicCommitIdOf } from '~/widgets/commitId'

type CommitHolder = Pick<WidgetRecord, 'versions' | 'ancestry' | 'lineage'>

function isOrdinal(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
}

/**
 * Which repo a version belongs to.
 *
 * Its own stamp when it has one. Otherwise (versions committed before stamping, or by the
 * phone) the record's lineage — except that a version older than the record's fork point
 * was inherited from the lineage it forked off.
 */
export function lineageOfVersion(
  version: Pick<WidgetVersion, 'createdAt' | 'provenance'>,
  lineage: WidgetLineage | undefined
): string | undefined {
  const stamped = version.provenance?.lineageId
  if (typeof stamped === 'string' && stamped) return stamped
  const fork = lineage?.forkedFrom
  if (fork && version.createdAt < fork.at) return fork.lineageId
  return lineage?.id
}

/** Same rule for an ancestry entry. */
export function lineageOfCommit(commit: PublicCommit, lineage: WidgetLineage | undefined): string | undefined {
  if (commit.lineageId) return commit.lineageId
  const fork = lineage?.forkedFrom
  if (fork && commit.createdAt < fork.at) return fork.lineageId
  return lineage?.id
}

/**
 * The number every commit of a record carries — its stamp when it has one, else the count
 * the rail has always used (inherited commits first, then local versions in time order).
 * Keyed by commit id so ancestry and versions share one map.
 */
export function commitNumbers(holder: Pick<CommitHolder, 'versions' | 'ancestry'>): Map<string, number> {
  const out = new Map<string, number>()
  let last = -1
  const ancestry = [...(holder.ancestry ?? [])].sort((a, b) => a.createdAt - b.createdAt)
  for (const c of ancestry) {
    // A travelled number is believed as it is: with branches and forks, numbers are not
    // monotonic in time (a fork's v4 can be committed after the origin's v10).
    const n = isOrdinal(c.n) ? c.n : last + 1
    last = Math.max(last, n)
    const id = publicCommitIdOf(c)
    if (id) out.set(id, n)
  }
  const versions = [...holder.versions].sort((a, b) => a.createdAt - b.createdAt)
  for (const v of versions) {
    const stamped = v.provenance?.n
    const n = isOrdinal(stamped) ? stamped : last + 1
    last = Math.max(last, n)
    out.set(commitIdOf(v), n)
  }
  return out
}

/**
 * The number the rail shows (`v{n}`) for the version a holder is running: its active
 * version, else its newest. Null when it holds no versions.
 */
export function activeCommitNumber(
  holder: Pick<CommitHolder, 'versions' | 'ancestry'> & { activeVersionId: string | null }
): number | null {
  const active = holder.versions.find((v) => v.id === holder.activeVersionId) ?? holder.versions.at(-1)
  if (!active) return null
  return commitNumbers(holder).get(commitIdOf(active)) ?? null
}

/** The version a new commit was built on: its `parentId` when that is still held, else the
 *  newest version (the old "append to the end" reading, for callers that pass no parent). */
export function parentVersionOf(
  versions: readonly WidgetVersion[],
  version: Pick<WidgetVersion, 'parentId'>
): WidgetVersion | undefined {
  if (version.parentId) {
    const parent = versions.find((v) => v.id === version.parentId)
    if (parent) return parent
  }
  return versions[versions.length - 1]
}

/**
 * Stamp a commit's identity onto `version.provenance`, in place.
 *
 * `lineageId` is the repo the commit lands in — the record's lineage, or the new fork's id
 * when this commit forks. `existing.lineage` is the record's lineage BEFORE this commit, which
 * is what decides where its older versions belong.
 */
export function stampCommit(
  existing: CommitHolder | undefined,
  version: WidgetVersion,
  lineageId: string
): void {
  const provenance = (version.provenance ??= { origin: 'ai' })
  const codeHash = codeHashOf(version)
  provenance.codeHash = codeHash
  provenance.commitId = deriveCommitId(codeHash, version.createdAt)
  provenance.lineageId = lineageId

  const versions = existing?.versions ?? []
  if (!versions.length && !existing?.ancestry?.length) {
    provenance.n = 0
    delete provenance.parentCommitId
    return
  }
  const numbers = commitNumbers({ versions, ancestry: existing?.ancestry })
  const parent = parentVersionOf(versions, version)
  const parentN = parent ? numbers.get(commitIdOf(parent)) ?? -1 : -1
  if (parent) provenance.parentCommitId = commitIdOf(parent)

  // Highest number already used in the TARGET lineage, so the new one is unique there.
  let max = -1
  for (const v of versions) {
    if (lineageOfVersion(v, existing?.lineage) !== lineageId) continue
    max = Math.max(max, numbers.get(commitIdOf(v)) ?? -1)
  }
  for (const c of existing?.ancestry ?? []) {
    if (lineageOfCommit(c, existing?.lineage) !== lineageId) continue
    const id = publicCommitIdOf(c)
    if (id) max = Math.max(max, numbers.get(id) ?? -1)
  }
  provenance.n = Math.max(parentN, max) + 1
}

/**
 * Re-mint a copy's version ids and keep its tree intact.
 *
 * Every copy path re-mints ids (two copies on one canvas must not share a version-keyed
 * log), which used to cut every parent edge that pointed outside the copied set — and
 * published versions carry no `parentId` at all. Edges are rebuilt from `parentCommitId`
 * where the id map has no answer, and each copy gets its commit id written down explicitly so
 * nothing downstream depends on re-deriving it.
 */
export function cloneVersionsForCopy(
  versions: readonly WidgetVersion[],
  mintId: () => string
): { versions: WidgetVersion[]; idMap: Map<string, string> } {
  const idMap = new Map<string, string>()
  for (const v of versions) idMap.set(v.id, mintId())
  const byCommit = new Map<string, string>()
  for (const v of versions) byCommit.set(commitIdOf(v), idMap.get(v.id)!)
  const cloned = versions.map((v): WidgetVersion => {
    const commitId = commitIdOf(v)
    const parentCommit = v.provenance?.parentCommitId
    const parentId = (v.parentId ? idMap.get(v.parentId) : undefined)
      ?? (isCommitId(parentCommit) ? byCommit.get(parentCommit) : undefined)
    const provenance = v.provenance
      ? { ...v.provenance, commitId }
      : { origin: 'import' as const, commitId }
    return { ...v, id: idMap.get(v.id)!, parentId, provenance }
  })
  return { versions: cloned, idMap }
}

/**
 * Point a copied thread's "Widget updated" links at the copy's versions.
 *
 * A turn names the version it built by id, and ids are re-minted on copy, so without this
 * every link in an installed thread dangled. Matched through the commit id: a turn that
 * travelled with one (published threads, 0192) uses it; otherwise the SOURCE's version list
 * translates its old id. A turn whose commit the copy does not hold keeps the commit id (it
 * can still be fetched) and loses the dead version id.
 */
export function remapChatVersions(
  chat: readonly WidgetChatMessage[],
  source: readonly WidgetVersion[],
  copy: readonly WidgetVersion[]
): WidgetChatMessage[] {
  const commitOfSource = new Map<string, string>()
  for (const v of source) commitOfSource.set(v.id, commitIdOf(v))
  const versionOfCommit = new Map<string, string>()
  for (const v of copy) versionOfCommit.set(commitIdOf(v), v.id)
  return chat.map((m) => {
    const commitId = (isCommitId(m.commitId) ? m.commitId : undefined)
      ?? (m.versionId ? commitOfSource.get(m.versionId) : undefined)
    if (!commitId) return m.versionId ? { ...m, versionId: undefined } : m
    const versionId = versionOfCommit.get(commitId)
    const next: WidgetChatMessage = { ...m, commitId }
    if (versionId) next.versionId = versionId
    else delete next.versionId
    return next
  })
}

/** A thread's turns, each carrying the commit id of the version it names — what publishing
 *  sends, so a reader can link turns to commits after their version ids are re-minted. */
export function chatWithCommitIds(
  chat: readonly WidgetChatMessage[],
  versions: readonly WidgetVersion[]
): WidgetChatMessage[] {
  const commitOf = new Map<string, string>()
  for (const v of versions) commitOf.set(v.id, commitIdOf(v))
  return chat.map((m) => {
    if (isCommitId(m.commitId) || !m.versionId) return m
    const commitId = commitOf.get(m.versionId)
    return commitId ? { ...m, commitId } : m
  })
}
