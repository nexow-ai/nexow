// WIDGET LINEAGE — the identity a widget keeps for its whole life, across every
// copy, install, device and account.
//
// The problem this solves: `widgetId` is an INSTANCE id. It is re-minted every time
// a widget is copied, deployed from the library, added from the community or
// installed from the marketplace (see createWidgetRecord / buildScreen), because two
// copies on one canvas must not share a record. That is correct for storage and
// useless for provenance: it means the same widget, installed twice, has no id in
// common with itself, and nothing links a published widget back to the conversation
// that created it.
//
// So identity is split in two:
//
//   widgetId   — WHERE this copy lives (per-canvas, re-minted on every copy)
//   lineage.id — WHAT this widget IS (minted once at inception, preserved forever)
//
// A straight copy — install, deploy, add-from-community — keeps `lineage.id`: it is
// the same widget, running somewhere else. The moment someone who is not its author
// commits a change to it, that copy stops being the original and becomes a FORK: it
// mints a fresh lineage id and records the edge it came off (`forkedFrom`), so the
// chain from any widget back to its inception is walkable by anyone holding it.
//
// Per-VERSION attribution (who wrote each commit) lives on WidgetVersion.provenance
// and is copied verbatim by every path here. Lineage is the widget-level frame
// around that: where the whole history began, and which fork of it you are holding.
//
// Pure module — no I/O, no Nuxt. The db layer persists what these functions return.

import type { WidgetVersion } from '~/widgets/db'
import type { PublicCommit } from '~/widgets/history'
import { commitIdOf } from '~/widgets/commitId'
import { commitNumbers, parentVersionOf, stampCommit } from '~/widgets/commit'

/** Who committed something, as recorded at the time (never re-resolved later). */
export interface LineageActor {
  authorId?: string
  authorUsername?: string
}

/** The edge from a fork back to the lineage it split off. */
export interface LineageFork extends LineageActor {
  /** The lineage this one forked from. */
  lineageId: string
  /** The version it forked AT — the last commit the fork shares with its parent.
   *  Recorded as a content hash, not a version id: ids are re-minted on every copy,
   *  so only the hash still means anything on the other side of an install. */
  atCodeHash?: string
  /** The exact commit it forked at (see ~/widgets/commitId) — the commit the forker's
   *  first change was BUILT ON, not whatever happened to be newest. */
  atCommitId?: string
  /** Human anchor for the fork point: which numbered commit of the parent it was. */
  atVersion: number
  /** When the fork happened. */
  at: number
}

/** How this copy arrived on this device, when it did not start here. */
export interface LineageInstall extends LineageActor {
  /** 'file' is an exported screen bundle re-imported from a .zip (app/screens). */
  source: 'marketplace' | 'community' | 'library' | 'copy' | 'file' | 'repo'
  at: number
  /** Marketplace only: the published asset + version this copy materialised from. */
  assetId?: string
  assetVersion?: number
  /** Marketplace only: the root of the PUBLICATION chain (distinct from lineage.id,
   *  which is the root of the WIDGET). */
  rootAssetId?: string
}

export interface WidgetLineage {
  /** Stable identity of the widget itself, since inception. */
  id: string
  /** When the lineage began — the original creation, not this copy's install. */
  createdAt: number
  /** Who started it. Absent for widgets created signed-out or in privacy mode. */
  originAuthorId?: string
  originAuthorUsername?: string
  /** Set when this lineage split off another one. */
  forkedFrom?: LineageFork
  /** Set when this copy did not originate on this device. */
  installedFrom?: LineageInstall
}

/** A widget's lineage as it begins: created here, by whoever is signed in. */
export function newLineage(id: string, at: number, author: LineageActor = {}): WidgetLineage {
  return {
    id,
    createdAt: at,
    ...(author.authorId ? { originAuthorId: author.authorId } : {}),
    ...(author.authorUsername ? { originAuthorUsername: author.authorUsername } : {})
  }
}

/**
 * The lineage a COPY carries: the same widget, somewhere else.
 *
 * Deliberately preserves `id`, `createdAt` and the origin author — an install is not
 * a new widget and must not read as one. Only `installedFrom` is (re)written, so the
 * copy can say how it got here without pretending it started here.
 */
export function copiedLineage(
  source: WidgetLineage,
  install: LineageInstall
): WidgetLineage {
  return { ...source, installedFrom: install }
}

/**
 * The lineage a FORK carries: a new identity that remembers the one it came from.
 *
 * `installedFrom` is dropped on purpose — once you have edited it, how the parent
 * reached you is a fact about the parent, and `forkedFrom` is the edge that matters.
 */
export function forkedLineage(
  parent: WidgetLineage,
  newId: string,
  at: number,
  by: LineageActor,
  fork: { atVersion: number; atCodeHash?: string; atCommitId?: string }
): WidgetLineage {
  return {
    id: newId,
    createdAt: parent.createdAt,
    ...(parent.originAuthorId ? { originAuthorId: parent.originAuthorId } : {}),
    ...(parent.originAuthorUsername ? { originAuthorUsername: parent.originAuthorUsername } : {}),
    forkedFrom: {
      lineageId: parent.id,
      atVersion: fork.atVersion,
      at,
      ...(fork.atCodeHash ? { atCodeHash: fork.atCodeHash } : {}),
      ...(fork.atCommitId ? { atCommitId: fork.atCommitId } : {}),
      ...(by.authorId ? { authorId: by.authorId } : {}),
      ...(by.authorUsername ? { authorUsername: by.authorUsername } : {})
    }
  }
}

/** Who a lineage currently belongs to: whoever forked it last, or its originator. */
export function lineageOwner(lineage?: WidgetLineage): string | undefined {
  return lineage?.forkedFrom?.authorId ?? lineage?.originAuthorId
}

/**
 * Does a commit by `actor` fork this lineage?
 *
 * Yes exactly when the widget already carries history that is not this actor's: a
 * copy of someone else's widget diverges the first time you change it. Editing your
 * OWN widget — including one you installed from your own publication — is not a
 * fork, and neither is the first commit on a widget with no history at all.
 *
 * Asked against the LINEAGE first and the version stamps only as a fallback, because
 * the answer has to be stable: the imported commits stay in history forever, so a
 * test that only looked at them would re-fork on every single commit after the first.
 * Once the fork has happened the lineage owner is the forker, and their next commit
 * is ordinary work on a widget that is now theirs.
 *
 * Signed-out / privacy-mode commits carry no author id. They are treated as the
 * holder's own work (there is nobody to attribute them to and nowhere to publish
 * them), so a local-only user never accumulates fork noise.
 */
export function isForkingCommit(
  lineage: WidgetLineage | undefined,
  versions: readonly WidgetVersion[],
  actor: LineageActor
): boolean {
  const me = actor.authorId
  if (!me) return false
  // The first commit on an empty widget starts a lineage; it never forks one.
  if (!versions.length) return false
  const owner = lineageOwner(lineage)
  if (owner) return owner !== me
  // Pre-lineage record: any commit stamped with a DIFFERENT author means this
  // history is not solely mine.
  return versions.some((v) => {
    const author = v.provenance?.authorId
    return !!author && author !== me
  })
}

/**
 * The lineage a record predating lineage-tracking should have had, reconstructed
 * from the commits it still carries: it began when its oldest version did, authored
 * by whoever committed that version.
 *
 * Adopting (rather than minting a blank) is what keeps an old widget's identity
 * plausible — its history is right there in the versions, and inventing "created
 * today by nobody" would throw that away on the first read.
 */
export function adoptedLineage(id: string, versions: readonly WidgetVersion[], now: number): WidgetLineage {
  const first = versions[0]
  return newLineage(id, first?.createdAt ?? now, {
    authorId: first?.provenance?.authorId,
    authorUsername: first?.provenance?.authorUsername
  })
}

/** Everyone who has committed to this widget, oldest contribution first.
 *
 *  This is the "all the users that have modified it" list the version rail and the
 *  marketplace listing both show. Built from the per-version stamps rather than a
 *  join, so it keeps naming the right people on a device that has never heard of
 *  them, and an author renaming themselves later cannot rewrite it. */
export function lineageContributors(
  versions: readonly WidgetVersion[],
  lineage?: WidgetLineage
): Array<LineageActor & { versions: number }> {
  const byKey = new Map<string, LineageActor & { versions: number }>()

  const add = (actor: LineageActor, counts: boolean) => {
    const key = actor.authorId ?? `@${actor.authorUsername ?? ''}`
    if (!actor.authorId && !actor.authorUsername) return
    const existing = byKey.get(key)
    if (existing) {
      if (counts) existing.versions += 1
      // A later stamp carries the newer handle; keep the first one seen for the
      // origin and let real commits fill in an id the origin stamp may lack.
      if (!existing.authorId && actor.authorId) existing.authorId = actor.authorId
      return
    }
    byKey.set(key, { ...actor, versions: counts ? 1 : 0 })
  }

  // The originator first, even if their commits were pruned out of this copy.
  if (lineage?.originAuthorId || lineage?.originAuthorUsername) {
    add({ authorId: lineage.originAuthorId, authorUsername: lineage.originAuthorUsername }, false)
  }
  for (const v of versions) {
    const p = v.provenance
    if (p?.authorId || p?.authorUsername) {
      add({ authorId: p.authorId, authorUsername: p.authorUsername }, true)
    }
  }
  return [...byKey.values()]
}

/**
 * The lineage a commit lands on — and the fork decision — resolved in ONE place so
 * the IndexedDB writer and its cloud twin cannot drift on what counts as a fork.
 *
 * Mutates `version.provenance`: `fork` when the commit forks, because the fork point has
 * to be legible from the version list alone (that is what the rail draws, and what someone
 * installing THIS copy reads to see where it split off and under whom), and the commit's
 * identity — id, parent commit, lineage, number (see ~/widgets/commit). Every commit path
 * calls this, so every commit is stamped without any of them changing.
 *
 * The fork point is the version the change was BUILT ON (`version.parentId`): restoring v3
 * of someone's ten-version widget and editing it forks at v3, not at v10.
 *
 * `mintId` is injected rather than imported so this module stays pure (and so the two
 * db layers keep using their own id source).
 */
export function resolveCommitLineage(
  existing: { versions: readonly WidgetVersion[]; lineage?: WidgetLineage; ancestry?: readonly PublicCommit[] } | undefined,
  version: WidgetVersion,
  mintId: () => string
): WidgetLineage {
  const actor: LineageActor = {
    authorId: version.provenance?.authorId,
    authorUsername: version.provenance?.authorUsername
  }
  const holder = existing
    ? { versions: [...existing.versions], ancestry: existing.ancestry ? [...existing.ancestry] : undefined, lineage: existing.lineage }
    : undefined
  if (!existing) {
    const lineage = newLineage(mintId(), version.createdAt, actor)
    stampCommit(undefined, version, lineage.id)
    return lineage
  }

  // A record can exist with NO versions — every widget chatted with before its first
  // build has one, because the thread is persisted from the first message. That first
  // commit IS the inception, so the lineage is stamped with its author; adopting from
  // an empty version list would hand the widget an anonymous identity on the single
  // most common path there is.
  const current = existing.lineage ?? (existing.versions.length
    ? adoptedLineage(mintId(), existing.versions, version.createdAt)
    : newLineage(mintId(), version.createdAt, actor))
  if (!isForkingCommit(current, existing.versions, actor)) {
    stampCommit(holder && { ...holder, lineage: current }, version, current.id)
    return current
  }

  if (version.provenance) version.provenance.fork = true
  const parent = parentVersionOf(existing.versions, version)
  const numbers = commitNumbers({ versions: [...existing.versions], ancestry: existing.ancestry ? [...existing.ancestry] : undefined })
  const forked = forkedLineage(current, mintId(), version.createdAt, actor, {
    // Same scale as the rail: the parent commit's number since inception.
    atVersion: parent ? numbers.get(commitIdOf(parent)) ?? 0 : 0,
    atCodeHash: parent?.provenance?.codeHash,
    atCommitId: parent ? commitIdOf(parent) : undefined
  })
  stampCommit(holder && { ...holder, lineage: current }, version, forked.id)
  return forked
}

/**
 * Parse a lineage off a published payload.
 *
 * Published artifacts are jsonb from the network, so nothing here is believed until
 * it is checked — an installed widget's identity is exactly the sort of field a
 * forged payload would want to control. A lineage without a usable id is dropped
 * whole rather than patched: a copy that starts a fresh lineage is merely
 * untraceable, while one that adopts a half-parsed identity would be WRONG, and
 * wrong provenance is worse than absent provenance.
 */
export function parseLineage(value: unknown): WidgetLineage | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const l = value as Record<string, unknown>
  if (typeof l.id !== 'string' || !l.id.trim()) return undefined
  const createdAt = typeof l.createdAt === 'number' && Number.isFinite(l.createdAt) ? l.createdAt : Date.now()
  const out: WidgetLineage = { id: l.id, createdAt }
  if (typeof l.originAuthorId === 'string') out.originAuthorId = l.originAuthorId
  if (typeof l.originAuthorUsername === 'string') out.originAuthorUsername = l.originAuthorUsername

  const f = l.forkedFrom
  if (f && typeof f === 'object' && !Array.isArray(f)) {
    const fork = f as Record<string, unknown>
    if (typeof fork.lineageId === 'string' && fork.lineageId.trim()) {
      out.forkedFrom = {
        lineageId: fork.lineageId,
        atVersion: typeof fork.atVersion === 'number' ? fork.atVersion : 0,
        at: typeof fork.at === 'number' ? fork.at : createdAt,
        ...(typeof fork.atCodeHash === 'string' ? { atCodeHash: fork.atCodeHash } : {}),
        ...(typeof fork.atCommitId === 'string' && /^[a-z0-9-]{8,96}$/.test(fork.atCommitId) ? { atCommitId: fork.atCommitId } : {}),
        ...(typeof fork.authorId === 'string' ? { authorId: fork.authorId } : {}),
        ...(typeof fork.authorUsername === 'string' ? { authorUsername: fork.authorUsername } : {})
      }
    }
  }
  // `installedFrom` is NOT parsed: how the publisher's copy reached them is their
  // history, and this copy is about to overwrite it with how it reached HERE.
  return out
}

/** Short, human form of a lineage id — the widget's traceable "serial number".
 *  Same 7-char git-style spelling the version chips use, so the two read alike. */
export function shortLineageId(id: string): string {
  return id.replace(/-/g, '').slice(0, 7)
}
