// Lay a widget's tree out as a git graph: one lane per repo (the original first, then each
// fork beside the repo it forked), one row per commit (newest at the top), and an edge from
// every commit to the one it was built on — straight down a lane, or across lanes at a fork
// point. Pure, so the layout is tested without a DOM.
//
// Built for hundreds of forks: the caller passes only the repos it has expanded (the chain to
// the original and whatever the reader opened); the rest are counted, not drawn.

import type { RepoCommit, WidgetRepo } from './types'

export interface GraphLane {
  repo: WidgetRepo
  index: number
  /** Depth in the fork tree: 0 for the original. */
  depth: number
}

export interface GraphRow {
  commit: RepoCommit
  row: number
  lane: number
}

export interface GraphEdge {
  fromRow: number
  fromLane: number
  toRow: number
  toLane: number
  /** Crosses into another repo: a fork point. */
  fork: boolean
}

export interface GraphLayout {
  lanes: GraphLane[]
  rows: GraphRow[]
  edges: GraphEdge[]
}

/**
 * Lane order: depth-first through the fork tree from the root, each repo followed by its own
 * forks (most recently active first), so a fork always sits right of what it forked.
 */
export function orderLanes(repos: readonly WidgetRepo[], rootLineageId: string): GraphLane[] {
  const byParent = new Map<string, WidgetRepo[]>()
  const byId = new Map(repos.map((r) => [r.lineageId, r]))
  for (const r of repos) {
    const parent = r.forkVerified && r.forkedFromLineageId && byId.has(r.forkedFromLineageId) ? r.forkedFromLineageId : null
    if (!parent || r.lineageId === rootLineageId) continue
    const list = byParent.get(parent) ?? []
    list.push(r)
    byParent.set(parent, list)
  }
  for (const list of byParent.values()) list.sort((a, b) => (b.lastCommitAt ?? 0) - (a.lastCommitAt ?? 0))

  const lanes: GraphLane[] = []
  const seen = new Set<string>()
  const visit = (repo: WidgetRepo, depth: number) => {
    if (seen.has(repo.lineageId)) return
    seen.add(repo.lineageId)
    lanes.push({ repo, index: lanes.length, depth })
    for (const child of byParent.get(repo.lineageId) ?? []) visit(child, depth + 1)
  }
  const root = byId.get(rootLineageId)
  if (root) visit(root, 0)
  // Anything not reachable from the root (an unverified fork, a page boundary) still gets
  // a lane, after the tree.
  for (const r of [...repos].sort((a, b) => (b.lastCommitAt ?? 0) - (a.lastCommitAt ?? 0))) visit(r, 1)
  return lanes
}

export function layoutRepoGraph(input: {
  repos: readonly WidgetRepo[]
  rootLineageId: string
  /** Commits per repo, for the repos being drawn. */
  commits: ReadonlyMap<string, readonly RepoCommit[]>
}): GraphLayout {
  const lanes = orderLanes(input.repos.filter((r) => input.commits.has(r.lineageId)), input.rootLineageId)
  const laneOf = new Map(lanes.map((l) => [l.repo.lineageId, l.index]))

  const all: RepoCommit[] = []
  const seen = new Set<string>()
  for (const lane of lanes) {
    for (const c of input.commits.get(lane.repo.lineageId) ?? []) {
      const key = `${c.lineageId}:${c.id}`
      if (seen.has(key)) continue
      seen.add(key)
      all.push(c)
    }
  }
  all.sort((a, b) => b.createdAt - a.createdAt || b.n - a.n)
  const rows: GraphRow[] = all.map((commit, row) => ({ commit, row, lane: laneOf.get(commit.lineageId) ?? 0 }))

  const rowOf = new Map(rows.map((r) => [`${r.commit.lineageId}:${r.commit.id}`, r]))
  const edges: GraphEdge[] = []
  for (const r of rows) {
    const parentId = r.commit.parentId
    if (!parentId) continue
    const parent = (r.commit.parentLineageId ? rowOf.get(`${r.commit.parentLineageId}:${parentId}`) : undefined)
      ?? rowOf.get(`${r.commit.lineageId}:${parentId}`)
    if (!parent) continue
    edges.push({ fromRow: parent.row, fromLane: parent.lane, toRow: r.row, toLane: r.lane, fork: parent.lane !== r.lane })
  }
  return { lanes, rows, edges }
}

/** How many forks of each drawn repo are NOT drawn — the "+12 forks" a lane shows. */
export function hiddenForkCounts(repos: readonly WidgetRepo[], drawn: ReadonlySet<string>): Map<string, number> {
  const out = new Map<string, number>()
  for (const r of repos) {
    if (drawn.has(r.lineageId) || !r.forkedFromLineageId) continue
    out.set(r.forkedFromLineageId, (out.get(r.forkedFromLineageId) ?? 0) + 1)
  }
  return out
}

/** Everyone who committed anywhere in the drawn tree, most commits first. */
export function treeContributors(rows: readonly GraphRow[]): Array<{ authorId?: string; authorUsername?: string; commits: number }> {
  const byKey = new Map<string, { authorId?: string; authorUsername?: string; commits: number }>()
  for (const { commit } of rows) {
    const key = commit.authorId ?? `@${commit.authorUsername ?? ''}`
    if (!commit.authorId && !commit.authorUsername) continue
    const entry = byKey.get(key) ?? { authorId: commit.authorId, authorUsername: commit.authorUsername, commits: 0 }
    entry.commits += 1
    byKey.set(key, entry)
  }
  return [...byKey.values()].sort((a, b) => b.commits - a.commits)
}
