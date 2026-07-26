// Pure helpers shared by BOTH widget-store backends (the IndexedDB driver in
// ./index.ts and the cloud driver in ~/sync/cloudDb.ts). Extracted so the cloud
// driver never imports the IndexedDB module (which would be a cycle: index.ts
// dispatches into cloudDb).

export interface PrunableVersion {
  id: string
  parentId?: string
}

// Cap retained version snapshots per widget/link. Each version stores the full
// code string, so an aggressively iterated widget would otherwise grow its record
// unbounded. The cap preserves the active version and its parent chain.
export const MAX_VERSIONS = 50
// Cap retained chat turns per widget record.
export const MAX_CHAT_MESSAGES = 200
// Cap persisted log lines per version.
export const MAX_LOGS = 500
// Cap the stored composer draft. Generous for a prompt, bounded so a paste of an entire file
// into the composer can't bloat the widget head (which every device replicates).
export const MAX_DRAFT_CHARS = 8000

/** Random id (UUID where available). */
export function newId(): string {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID()
  return Math.random().toString(36).slice(2, 11)
}

/**
 * Keep the most recent `max` versions plus the active version and its full
 * parent-chain ancestors (which restore + AI-iteration depend on), dropping the
 * rest. parentId links that would dangle after pruning are re-pointed to the
 * nearest surviving ancestor so iteration chains stay walkable. Returns the input
 * unchanged when already within the cap.
 */
export function pruneVersions<T extends PrunableVersion>(
  versions: T[],
  activeVersionId: string | null,
  max = MAX_VERSIONS
): T[] {
  if (versions.length <= max) return versions
  const byId = new Map(versions.map((v) => [v.id, v]))
  const keep = new Set<string>()
  // The GENESIS version is never dropped. Pruning keeps a RECENT window, so the very first
  // version is the first casualty — and that is precisely the one carrying the widget's origin
  // provenance (who created it, from which upstream marketplace version, at what cost). A
  // history that discards its own first entry is not an attributable history, and it is one row.
  if (versions[0]) keep.add(versions[0].id)
  // The active version and every ancestor of it: restore and AI iteration walk this chain.
  let cur: string | null | undefined = activeVersionId
  while (cur && byId.has(cur) && !keep.has(cur)) {
    keep.add(cur)
    cur = byId.get(cur)!.parentId
  }
  // Keep the most-recent `max` entries (the array is chronological, oldest first).
  //
  // NOTE ON WHAT `max` ACTUALLY BOUNDS: the recent WINDOW, not the total. Protected entries are
  // additive because they cannot be dropped without breaking restore, so the real worst case is
  // `protected + max`. Under linear iteration every version is an ancestor of the active one, so
  // the protected set is the entire history and this cap does nothing at all — which is why the
  // cloud driver stopped relying on it and gave each version its own doc instead.
  for (let i = Math.max(0, versions.length - max); i < versions.length; i++) keep.add(versions[i]!.id)
  const kept = versions.filter((v) => keep.has(v.id))
  const keptIds = new Set(kept.map((v) => v.id))
  return kept.map((v) => {
    if (!v.parentId || keptIds.has(v.parentId)) return v
    let p: string | undefined = byId.get(v.parentId)?.parentId
    while (p && !keptIds.has(p)) p = byId.get(p)?.parentId
    return { ...v, parentId: p }
  })
}
