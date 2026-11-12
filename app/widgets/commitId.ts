// WIDGET COMMIT IDS — the one name a commit keeps on every copy.
//
// A version's `id` is an INSTANCE id: createWidgetRecord re-mints it on every copy, so two
// copies of the same widget share no version id, and a published history (which carries no
// ids at all before this) could not say which commit was built on which. That is what made
// the timeline a flat, time-sorted list and a fork point a guess.
//
// A commit id is derived, not minted: `<codeHash>-<createdAt in hex>`. Both inputs already
// survive every copy path — `createdAt` is spread onto copies, the content hash is stamped
// at commit time and travels in provenance and in published history — so an old copy, a
// version the phone wrote (no stamps), an ancestry entry and a published history row all
// agree on the id without a backfill, and SQL can compute the same string
// (`code_hash || '-' || to_hex(created_ms)`).
//
// It is an identity, not a security primitive: the hash is FNV-1a (see db/codeHash), cheap
// to collide on purpose. The registry keys commits by (lineage, commit), so a colliding id
// in someone else's repo can only ever describe that repo.
//
// Leaf module (types + pure helpers only) so history, lineage and both storage drivers can
// import it without a cycle.

import type { WidgetVersion } from '~/widgets/db'
import type { PublicCommit } from '~/widgets/history'
import { hashWidgetFiles } from '~/widgets/db/codeHash'
import { versionFiles } from '~/widgets/files'

/** The alphabet SQL accepts (`public.widget_commit_id`, migration 0192). */
export const COMMIT_ID_RE = /^[a-z0-9-]{8,96}$/

export function isCommitId(value: unknown): value is string {
  return typeof value === 'string' && COMMIT_ID_RE.test(value)
}

/** `<codeHash>-<createdAt hex>` — see the module note. */
export function deriveCommitId(codeHash: string, createdAt: number): string {
  const at = Number.isFinite(createdAt) && createdAt > 0 ? Math.floor(createdAt) : 0
  return `${codeHash.toLowerCase()}-${at.toString(16)}`
}

/** The content hash a version carries, or the one its stored code produces. */
export function codeHashOf(version: Pick<WidgetVersion, 'code' | 'files' | 'provenance'>): string {
  const stamped = version.provenance?.codeHash
  return typeof stamped === 'string' && stamped ? stamped : hashWidgetFiles(versionFiles(version))
}

/** A local version's commit id: the stamp it carries, else the derivation. */
export function commitIdOf(version: Pick<WidgetVersion, 'code' | 'files' | 'provenance' | 'createdAt'>): string {
  const stamped = version.provenance?.commitId
  if (isCommitId(stamped)) return stamped
  return deriveCommitId(codeHashOf(version), version.createdAt)
}

/** A published commit's id: the one it travelled with, else the derivation, else none
 *  (a pre-hash commit has nothing to derive from — it can be shown, not addressed). */
export function publicCommitIdOf(commit: Pick<PublicCommit, 'id' | 'codeHash' | 'createdAt'>): string | undefined {
  if (isCommitId(commit.id)) return commit.id
  return commit.codeHash ? deriveCommitId(commit.codeHash, commit.createdAt) : undefined
}

/** Short, git-style spelling for chips and hover cards: the first 7 hash characters. */
export function shortCommitId(id: string): string {
  return id.replace(/-/g, '').slice(0, 7)
}
