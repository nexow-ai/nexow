// PUBLIC COMMIT HISTORY — the part of a widget's past that travels with it.
//
// A widget's local history is WidgetVersion[]: prompt, code, usage, provenance. Most
// of that must not be published. The prompt is the author's own words, the token
// usage is their billing, and shipping every historical code blob would multiply the
// payload by the number of builds. That is why publishing used to ship exactly one
// code blob with no history at all — and why an installed widget arrived looking as
// though it had been born, complete, on the installer's canvas.
//
// A PublicCommit is the honest middle: it says a commit happened, when, by whom, of
// what kind, and — through the content hash — WHICH code it produced, without
// carrying the prompt, the spend, or the body. That is enough to answer the questions
// traceability is actually about:
//
//   Who has touched this widget, and in what order?
//   Which of those commits am I running right now?
//   Where did this copy split off from someone else's?
//
// The commits before a copy existed land on the record as `ancestry` (they have no
// local code and never will); commits made here are ordinary versions. The rail draws
// both as one timeline, which is what makes an installed widget's past visible at all.

import type { WidgetVersion, WidgetVersionOrigin } from '~/widgets/db'
import type { LineageActor } from '~/widgets/lineage'
import { commitIdOf, isCommitId, publicCommitIdOf } from '~/widgets/commitId'

/** One commit, as it travels: metadata only, no prompt / code / spend. */
export interface PublicCommit extends LineageActor {
  /** Content hash of the code this commit produced (see hashWidgetCode). The only
   *  version identity that survives a copy, since version ids are re-minted. */
  codeHash?: string
  createdAt: number
  origin: WidgetVersionOrigin
  /**
   * Position since inception, 0-based — assigned while the whole history was still
   * present, and carried from then on.
   *
   * It has to travel, because a number derived from position in the surviving list
   * stops being true the moment the list is capped: a widget whose middle commits were
   * dropped would renumber what remains and report `v200` for the 245th commit, and two
   * copies that trimmed differently would disagree about which commit `v200` even is.
   * Absent on records published before this was recorded — those fall back to counting.
   */
  n?: number
  /** This commit is where the widget forked off another lineage. */
  fork?: boolean
  /** Model that wrote it, for `origin: 'ai'`. Named because "which AI built this"
   *  is part of what an installer is entitled to know about code they will run. */
  model?: string
  /** The commit's id (see ~/widgets/commitId). Absent on history published before ids
   *  travelled — `publicCommitIdOf()` derives it from the hash for those. */
  id?: string
  /** The commit it was built on: the edge that makes history a tree, not a line. */
  parentId?: string
  /** The repo (lineage) it was committed in. */
  lineageId?: string
  /** Its author uploaded a still of it (`profile-posts/<authorId>/widget-thumbs/<id>.jpg`). */
  thumb?: boolean
}

/** Ancestry is unbounded by nature (a widget can be forked forever), and it rides in
 *  every published payload — so it is capped. */
export const MAX_PUBLIC_HISTORY = 200

/**
 * Next ordinal after `last`. A travelled `source` wins when it is strictly ahead,
 * so a capped history keeps the gap it was published with. Otherwise count on:
 * the first commit is 0.
 */
export function nextOrdinal(last: number, source?: number): number {
  return typeof source === 'number' && Number.isFinite(source) && source > last
    ? Math.floor(source)
    : last + 1
}

/**
 * The ordinal each LOCAL version carries on the timeline — `v4` as the rail draws it.
 *
 * The rail numbers one line out of two sources: the inherited commits first (sorted by
 * time, honouring any ordinal that travelled with them), then this copy's own versions,
 * which never carry one and simply count on. Anything that quotes a version number
 * outside the rail — the run prompt, the editor's version chip — has to arrive at the
 * same answer, or two parts of the same panel would call the same commit by different
 * names.
 *
 * @param history versions NEWEST-FIRST (the shape the rail is handed)
 */
export function versionOrdinals(
  history: readonly WidgetVersion[],
  ancestry: readonly PublicCommit[] = []
): Map<string, number> {
  // A commit's stamped number when it has one (~/widgets/commit: unique within its
  // lineage, so a branch or a fork keeps the number it was committed with), the old count
  // otherwise — so the rail, the run prompt and the editor chip keep agreeing. Keyed by
  // version id, so two versions can never share an entry.
  let last = -1
  for (const c of [...ancestry].sort((a, b) => a.createdAt - b.createdAt)) {
    const n = isOrdinal(c.n) ? c.n : last + 1
    last = Math.max(last, n)
  }
  const out = new Map<string, number>()
  for (const v of [...history].reverse()) {
    const stamped = v.provenance?.n
    const n = isOrdinal(stamped) ? stamped : last + 1
    last = Math.max(last, n)
    out.set(v.id, n)
  }
  return out
}

function isOrdinal(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
}

/**
 * Number a chronological run of commits, preserving any ordinal that already travelled.
 *
 * An ordinal assigned upstream is the authoritative one: it was set while the commits
 * either side of it still existed. Renumbering by position would erase exactly the gap
 * that a cap left behind. Commits with no ordinal (the local versions appended on this
 * device) simply continue from the last one seen.
 */
function numberCommits(chronological: readonly PublicCommit[]): PublicCommit[] {
  let last = -1
  return chronological.map((c) => {
    // A stamped number is kept as it is — branches and forks are not monotonic in time
    // (see ~/widgets/commit). Unnumbered commits count on from the highest seen.
    const n = typeof c.n === 'number' && Number.isInteger(c.n) && c.n >= 0 ? c.n : last + 1
    last = Math.max(last, n)
    return { ...c, n }
  })
}

/**
 * Trim an over-long history from the MIDDLE, keeping both ends.
 *
 * Keeping only the oldest — which is what this used to do — threw away the run the
 * local versions attach to, so an installed copy numbered its own versions as though
 * they followed commit 200 when they actually followed commit 245. Inception is still
 * the half nobody else can reconstruct, so it keeps the larger share; the recent half
 * is what makes the numbering of everything after it correct.
 */
function capHistory(chronological: readonly PublicCommit[]): PublicCommit[] {
  if (chronological.length <= MAX_PUBLIC_HISTORY) return [...chronological]
  const head = Math.ceil(MAX_PUBLIC_HISTORY / 2)
  const tail = MAX_PUBLIC_HISTORY - head
  return [...chronological.slice(0, head), ...chronological.slice(chronological.length - tail)]
}

/** Project one local version to its publishable form. */
export function toPublicCommit(v: WidgetVersion): PublicCommit {
  const p = v.provenance
  return {
    createdAt: v.createdAt,
    origin: p?.origin ?? 'ai',
    id: commitIdOf(v),
    ...(p?.codeHash ? { codeHash: p.codeHash } : {}),
    ...(isCommitId(p?.parentCommitId) ? { parentId: p.parentCommitId } : {}),
    ...(p?.lineageId ? { lineageId: p.lineageId } : {}),
    ...(typeof p?.n === 'number' ? { n: p.n } : {}),
    ...(p?.authorId ? { authorId: p.authorId } : {}),
    ...(p?.authorUsername ? { authorUsername: p.authorUsername } : {}),
    ...(p?.fork ? { fork: true } : {}),
    ...(p?.model ? { model: p.model } : {})
  }
}

/** The key two records agree on for "the same commit": its id, else (a pre-hash entry)
 *  when and by whom. Never the bare content hash — two commits that produced identical
 *  code (a revert) are two commits. */
export function commitKey(c: PublicCommit): string {
  return publicCommitIdOf(c) ?? `t:${c.createdAt}:${c.authorId ?? ''}`
}

/**
 * The full history to publish with a widget: what it inherited, then what happened
 * here. This is the "commit record since inception" that must survive every install.
 *
 * Deduplicated by content hash, because a copy's ancestry already describes the
 * commits its own versions were materialised from — without this, installing a widget
 * you published would show every early commit twice.
 */
export function publishableHistory(
  ancestry: readonly PublicCommit[] | undefined,
  versions: readonly WidgetVersion[]
): PublicCommit[] {
  const out: PublicCommit[] = []
  const seen = new Set<string>()
  const push = (c: PublicCommit) => {
    const key = commitKey(c)
    if (seen.has(key)) return
    seen.add(key)
    out.push(c)
  }
  for (const c of ancestry ?? []) push(c)
  for (const v of versions) push(toPublicCommit(v))
  out.sort((a, b) => a.createdAt - b.createdAt)
  // Number BEFORE capping — afterwards the information is gone.
  return capHistory(numberCommits(out))
}

/**
 * The ancestry an installed copy should record: the published history MINUS the
 * commits that arrived as real local versions, so the rail never shows a commit twice
 * (once as an ancestor, once as the version holding its code).
 */
export function ancestryForInstall(
  published: readonly PublicCommit[] | undefined,
  materialized: readonly WidgetVersion[]
): PublicCommit[] {
  if (!published?.length) return []
  const local = new Set(materialized.map((v) => commitIdOf(v)))
  return published.filter((c) => {
    const id = publicCommitIdOf(c)
    return !id || !local.has(id)
  })
}

/**
 * The ancestry a record should carry after pruning dropped some of its versions.
 *
 * Pruning is a STORAGE decision — each version holds a full copy of the code, so an
 * aggressively iterated widget cannot keep them all — but it was also silently a
 * HISTORY decision: a dropped version took its author, its timestamp and its place in
 * the chain with it, and a contributor could be erased from a widget purely because
 * the person holding it kept iterating.
 *
 * Demoting rather than deleting fixes that. The code is still gone (that is the point
 * of pruning), but the commit is still recorded, and the rail still names whoever made
 * it. Ancestry is metadata, so this trades bytes-per-version for tens of bytes.
 */
export function ancestryAfterPrune(
  existing: readonly PublicCommit[] | undefined,
  before: readonly WidgetVersion[],
  after: readonly WidgetVersion[]
): PublicCommit[] {
  if (before.length === after.length) return [...(existing ?? [])]
  const kept = new Set(after.map((v) => v.id))
  const dropped = before.filter((v) => !kept.has(v.id)).map(toPublicCommit)
  if (!dropped.length) return [...(existing ?? [])]
  const merged = publishableHistory(existing, []).concat(dropped)
    .sort((a, b) => a.createdAt - b.createdAt)
    .filter((c, i, all) => {
      // Dedupe by commit: a commit demoted twice (pruned, then its copy pruned again)
      // must not appear twice on the timeline.
      const key = commitKey(c)
      return all.findIndex((x) => commitKey(x) === key) === i
    })
  // A demoted version keeps whatever ordinal it already had; only the ones that never
  // carried one get counted in.
  return capHistory(numberCommits(merged))
}

/** Parse untrusted history off a payload — published artifacts are jsonb from the
 *  network, so every field is checked before it is believed. */
export function parsePublicHistory(value: unknown): PublicCommit[] {
  if (!Array.isArray(value)) return []
  const out: PublicCommit[] = []
  for (const raw of value.slice(0, MAX_PUBLIC_HISTORY)) {
    if (!raw || typeof raw !== 'object') continue
    const c = raw as Record<string, unknown>
    if (typeof c.createdAt !== 'number' || !Number.isFinite(c.createdAt)) continue
    const origin = c.origin
    out.push({
      createdAt: c.createdAt,
      origin: origin === 'manual' || origin === 'import' || origin === 'amend' ? origin : 'ai',
      // A whole non-negative ordinal or nothing — a bad one would renumber the rail, so
      // an absent ordinal (fall back to counting) is safer than a believed-bad one.
      ...(typeof c.n === 'number' && Number.isInteger(c.n) && c.n >= 0 ? { n: c.n } : {}),
      ...(typeof c.codeHash === 'string' ? { codeHash: c.codeHash } : {}),
      ...(typeof c.authorId === 'string' ? { authorId: c.authorId } : {}),
      ...(typeof c.authorUsername === 'string' ? { authorUsername: c.authorUsername } : {}),
      ...(c.fork === true ? { fork: true } : {}),
      ...(typeof c.model === 'string' ? { model: c.model } : {}),
      ...(isCommitId(c.id) ? { id: c.id } : {}),
      ...(isCommitId(c.parentId) ? { parentId: c.parentId } : {}),
      ...(typeof c.lineageId === 'string' && c.lineageId ? { lineageId: c.lineageId.slice(0, 64) } : {}),
      ...(c.thumb === true ? { thumb: true } : {})
    })
  }
  return out
}
